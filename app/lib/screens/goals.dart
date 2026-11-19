import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../data/api.dart';
import '../ui/pressable.dart';
import '../ui/theme.dart';
import '../ui/widgets.dart';
import 'schedule.dart';

const _kinds = {'weekly_hours': 'Hours a week', 'times_per_week': 'Times a week', 'daily': 'Daily'};

/// Goals: this week's progress for each goal, one timer at a time for hour goals, a tick for session and daily goals.
class GoalsScreen extends StatefulWidget {
  const GoalsScreen({super.key});
  @override
  State<GoalsScreen> createState() => GoalsScreenState();
}

class GoalsScreenState extends State<GoalsScreen> {
  Map<String, dynamic>? _g;
  String? _error;
  String? _busyId;

  @override
  void initState() {
    super.initState();
    load();
  }

  Map<String, dynamic>? _next; // next DevCareer item, if any

  Future<void> load() async {
    try {
      final now = DateTime.now();
      final results = await Future.wait([
        Api.instance.get('/v1/goals'),
        Api.instance.get('/v1/schedule', {'from': isoDay(now), 'to': isoDay(now.add(const Duration(days: 60)))}),
      ]);
      final upcoming = ((results[1] as Map)['items'] as List).cast<Map<String, dynamic>>().where((i) => i['doneAt'] == null);
      if (mounted)
        setState(() => (_g = results[0] as Map<String, dynamic>, _next = upcoming.isEmpty ? null : upcoming.first, _error = null));
    } catch (e) {
      if (mounted) setState(() => _error = e is ApiException ? e.message : 'Couldn\'t load. Pull to retry.');
    }
  }

  Future<void> _act(String id, String path) async {
    HapticFeedback.lightImpact();
    setState(() => _busyId = id);
    try {
      final g = await Api.instance.post(path) as Map<String, dynamic>;
      if (mounted) setState(() => _g = g);
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e is ApiException ? e.message : 'Couldn\'t save.')));
    } finally {
      if (mounted) setState(() => _busyId = null);
    }
  }

  @override
  Widget build(BuildContext context) {
    final g = _g;
    final goals = (g?['goals'] as List? ?? []).cast<Map<String, dynamic>>();
    final timer = g?['timer'] as Map<String, dynamic>?;
    return PageList(
      onRefresh: load,
      children: [
        const PageTitle('Goals'),
        const SizedBox(height: 4),
        Text('This week, Monday to Sunday', style: AppText.label),
        const SizedBox(height: 18),
        if (_error != null)
          Padding(
            padding: const EdgeInsets.only(bottom: 12),
            child: Text(_error!, style: AppText.label),
          ),
        if (timer != null) ...[
          _RunningCard(
            goal: timer['goal'] as String,
            start: DateTime.parse(timer['start'] as String),
            busy: _busyId == 'stop',
            onStop: () => _act('stop', '/v1/timer/stop'),
          ),
          const SizedBox(height: Space.gap),
        ],
        if (g != null && goals.isEmpty)
          HeroCard(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('No goals yet.', style: AppText.moneySecondary),
                const SizedBox(height: 10),
                Text('Add one below, or ask Ichaka to set one up.', style: AppText.label.copyWith(color: Palette.text)),
              ],
            ),
          ),
        for (final goal in goals) ...[_goalCard(goal), const SizedBox(height: 10)],
        const SizedBox(height: Space.gap),
        PillButton('Add goal', icon: Icons.add_rounded, onTap: () => _goalSheet()),
        const SizedBox(height: Space.section),
        SurfaceCard(
          onTap: () async {
            await Navigator.of(context).push(MaterialPageRoute(builder: (_) => const ScheduleScreen()));
            load();
          },
          child: Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text('DevCareer timetable', style: AppText.bodyStrong),
                    const SizedBox(height: 4),
                    Text(
                      _next == null
                          ? 'No upcoming sessions. Tap to import the curriculum.'
                          : 'Next: ${_next!['date'] == isoDay(DateTime.now()) ? 'today' : shortDate(_next!['date'] as String)} ${_next!['time']} · ${_next!['title']}',
                      style: AppText.label,
                      maxLines: 2,
                    ),
                  ],
                ),
              ),
              const Icon(Icons.chevron_right_rounded, color: Palette.secondary),
            ],
          ),
        ),
      ],
    );
  }

  Widget _goalCard(Map<String, dynamic> goal) {
    final id = goal['id'] as String;
    final kind = goal['kind'] as String;
    final running = goal['running'] == true;
    final doneToday = goal['done_today'] == true;
    final busy = _busyId == id;
    final Widget action;
    if (kind == 'weekly_hours') {
      action = _roundAction(
        running ? Icons.stop_rounded : Icons.play_arrow_rounded,
        running ? 'Stop timer' : 'Start timer for ${goal['name']}',
        busy,
        () => _act(id, running ? '/v1/timer/stop' : '/v1/goals/$id/timer'),
        filled: running,
      );
    } else if (kind == 'daily') {
      action = _roundAction(
        doneToday ? Icons.check_rounded : Icons.check_rounded,
        doneToday ? 'Done today' : 'Mark done today',
        busy,
        doneToday ? null : () => _act(id, '/v1/goals/$id/check'),
        filled: doneToday,
      );
    } else {
      action = _roundAction(Icons.add_rounded, 'Add a session', busy, () => _act(id, '/v1/goals/$id/check'));
    }
    return SurfaceCard(
      onTap: () => _goalSheet(goal),
      child: Row(
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Expanded(
                      child: Text(goal['name'] as String, style: AppText.bodyStrong, maxLines: 1, overflow: TextOverflow.ellipsis),
                    ),
                    Text(goal['label'] as String, style: AppText.label),
                  ],
                ),
                const SizedBox(height: 10),
                Bar((goal['fraction'] as num).toDouble(), color: (goal['fraction'] as num) >= 1 ? Palette.done : Palette.text),
              ],
            ),
          ),
          const SizedBox(width: 14),
          action,
        ],
      ),
    );
  }

  Widget _roundAction(IconData icon, String label, bool busy, VoidCallback? onTap, {bool filled = false}) => Pressable(
    onTap: busy ? null : onTap,
    semanticLabel: label,
    child: Container(
      width: 44,
      height: 44,
      decoration: BoxDecoration(color: filled ? Palette.text : Palette.page, shape: BoxShape.circle),
      child: busy
          ? const Padding(
              padding: EdgeInsets.all(12),
              child: CircularProgressIndicator(strokeWidth: 2, color: Palette.text),
            )
          : Icon(icon, color: filled ? Palette.page : Palette.text, size: 22),
    ),
  );

  /// New goal, or edit/delete an existing one.
  Future<void> _goalSheet([Map<String, dynamic>? goal]) async {
    final name = TextEditingController(text: goal?['name'] as String? ?? '');
    var kind = goal?['kind'] as String? ?? 'weekly_hours';
    final amount = TextEditingController(
      text: goal == null ? '' : '${goal['weeklyHours'] ?? goal['sessionsPerWeek'] ?? ''}'.replaceAll(RegExp(r'\.0$'), ''),
    );
    await showFormSheet<void>(
      context,
      title: goal == null ? 'New goal' : 'Edit goal',
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, set) => SaveForm(
          fields: [
            Field(label: 'Name', controller: name, autofocus: goal == null, hint: 'e.g. Course'),
            const SizedBox(height: 12),
            if (goal == null) ...[
              Text('Type', style: AppText.caption),
              const SizedBox(height: 6),
              ChoicePills(options: _kinds, value: kind, onChanged: (v) => set(() => kind = v)),
              const SizedBox(height: 12),
            ],
            if (kind != 'daily') Field(label: kind == 'weekly_hours' ? 'Hours a week' : 'Times a week', controller: amount, number: true),
          ],
          action: goal == null ? 'Save goal' : 'Save changes',
          onSave: () async {
            if (name.text.trim().isEmpty) return 'Give the goal a name.';
            final n = num.tryParse(amount.text);
            if (kind != 'daily' && (n == null || n <= 0)) return 'Enter ${kind == 'weekly_hours' ? 'the hours' : 'how many times'} a week.';
            final body = {
              'name': name.text.trim(),
              if (kind == 'weekly_hours') 'weekly_hours': n,
              if (kind == 'times_per_week') 'sessions_per_week': n?.round(),
            };
            final g =
                await Api.instance.post(goal == null ? '/v1/goals' : '/v1/goals/${goal['id']}', {...body, if (goal == null) 'kind': kind})
                    as Map<String, dynamic>;
            if (mounted) setState(() => _g = g);
            return null;
          },
          secondary: goal == null
              ? null
              : PillButton(
                  'Delete goal',
                  primary: false,
                  onTap: () async {
                    Navigator.pop(ctx);
                    final g = await Api.instance.delete('/v1/goals/${goal['id']}') as Map<String, dynamic>;
                    if (mounted) setState(() => _g = g);
                  },
                ),
        ),
      ),
    );
  }
}

/// The running timer: ticks every second on the phone; the server keeps the start time.
class _RunningCard extends StatefulWidget {
  const _RunningCard({required this.goal, required this.start, required this.onStop, required this.busy});
  final String goal;
  final DateTime start;
  final VoidCallback onStop;
  final bool busy;
  @override
  State<_RunningCard> createState() => _RunningCardState();
}

class _RunningCardState extends State<_RunningCard> {
  late final Timer _tick;
  @override
  void initState() {
    super.initState();
    _tick = Timer.periodic(const Duration(seconds: 1), (_) => setState(() {}));
  }

  @override
  void dispose() {
    _tick.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final d = DateTime.now().difference(widget.start.toLocal());
    String two(int n) => n.toString().padLeft(2, '0');
    final text = '${two(d.inHours)}:${two(d.inMinutes % 60)}:${two(d.inSeconds % 60)}';
    return HeroCard(
      child: Row(
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('Running now', style: AppText.cardLabel),
                const SizedBox(height: 8),
                // Tabular figures so the digits don't jitter as they tick.
                Text(text, style: AppText.money.copyWith(fontFeatures: const [FontFeature.tabularFigures()])),
                const SizedBox(height: 8),
                Text(widget.goal, style: AppText.body),
              ],
            ),
          ),
          Pressable(
            onTap: widget.busy ? null : widget.onStop,
            semanticLabel: 'Stop timer',
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 14),
              decoration: BoxDecoration(color: Palette.text, borderRadius: BorderRadius.circular(Radii.pill)),
              child: Text('Stop', style: AppText.bodyStrong.copyWith(color: Palette.page)),
            ),
          ),
        ],
      ),
    );
  }
}
