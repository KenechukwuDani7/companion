import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../assistant/controller.dart';
import '../data/api.dart';
import '../data/notifications.dart';
import '../ui/pressable.dart';
import '../ui/theme.dart';
import '../ui/widgets.dart';
import 'move.dart';

/// The 9pm check-in: tick off today (DevCareer sessions, tasks, daily goals), see food, money and goals,
/// then plan tomorrow. On Sundays it also asks for the weekly weigh-in.
class EndOfDayScreen extends StatefulWidget {
  const EndOfDayScreen({super.key});
  @override
  State<EndOfDayScreen> createState() => _EndOfDayScreenState();
}

class _EndOfDayScreenState extends State<EndOfDayScreen> {
  Map<String, dynamic>? _d;
  String? _error;
  final _newTask = TextEditingController();

  @override
  void initState() {
    super.initState();
    AssistantController.instance.setPage('End of day');
    _load();
  }

  @override
  void dispose() {
    AssistantController.instance.setPage('Today');
    _newTask.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final d = await Api.instance.get('/v1/day') as Map<String, dynamic>;
      if (mounted) setState(() => (_d = d, _error = null));
    } catch (e) {
      if (mounted) setState(() => _error = e is ApiException ? e.message : 'Couldn\'t load. Pull to retry.');
    }
  }

  Future<void> _toggle(String path, Map<String, dynamic> item) async {
    HapticFeedback.selectionClick();
    final done = item['doneAt'] == null;
    setState(() => item['doneAt'] = done ? 'now' : null);
    try {
      await Api.instance.post(path, {'done': done});
      if (path.contains('/schedule/')) Notifications.instance.scheduleTimetable();
    } catch (_) {
      if (mounted) setState(() => item['doneAt'] = done ? null : 'now');
    }
  }

  Future<void> _addTask() async {
    final t = _newTask.text.trim();
    if (t.isEmpty) return;
    _newTask.clear();
    try {
      await Api.instance.post('/v1/tasks', {'title': t, 'date': 'tomorrow'});
      await _load();
    } catch (e) {
      if (mounted) setState(() => _error = e is ApiException ? e.message : 'Couldn\'t add it.');
    }
  }

  @override
  Widget build(BuildContext context) {
    final d = _d;
    final sessions = ((d?['schedule_today'] as List?) ?? []).cast<Map<String, dynamic>>();
    final tasks = ((d?['tasks_today'] as List?) ?? []).cast<Map<String, dynamic>>();
    final tomorrowTasks = ((d?['tasks_tomorrow'] as List?) ?? []).cast<Map<String, dynamic>>();
    final tomorrowSessions = ((d?['schedule_tomorrow'] as List?) ?? []).cast<Map<String, dynamic>>();
    final goals = ((d?['goals'] as List?) ?? []).cast<Map<String, dynamic>>();
    final food = (d?['food'] as Map?) ?? {};
    final money = (d?['money'] as Map?) ?? {};
    final doneCount = [...sessions, ...tasks].where((i) => i['doneAt'] != null).length;
    final total = sessions.length + tasks.length;

    return Scaffold(
      body: PageList(
        onRefresh: _load,
        topGap: 8,
        children: [
          Row(
            children: [
              RoundIconButton(icon: Icons.chevron_left_rounded, label: 'Back', onTap: () => Navigator.pop(context)),
              const Spacer(),
              Text('End of day', style: AppText.title),
              const Spacer(),
              const SizedBox(width: 44),
            ],
          ),
          const SizedBox(height: Space.section),
          if (_error != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 12),
              child: Text(_error!, style: AppText.label),
            ),
          if (d == null && _error == null)
            const SizedBox(
              height: 200,
              child: Center(child: CircularProgressIndicator(strokeWidth: 2, color: Palette.text)),
            ),
          if (d != null) ...[
            HeroCard(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text('Today', style: AppText.cardLabel),
                  const SizedBox(height: 10),
                  Text(total == 0 ? 'Nothing planned' : '$doneCount of $total done', style: AppText.moneySecondary),
                  const SizedBox(height: 12),
                  Text(
                    [
                      '${grouped((food['total_kcal'] as num?) ?? 0)}${food['target_kcal'] != null ? ' of ${grouped(food['target_kcal'] as num)}' : ''} kcal',
                      'spent ₦${grouped(((money['spent_kobo'] as num?) ?? 0) / 100)}',
                      if (((money['to_tag'] as num?) ?? 0) > 0) '${money['to_tag']} to tag',
                    ].join(' · '),
                    style: AppText.label.copyWith(color: Palette.text),
                  ),
                ],
              ),
            ),
            if (d['is_sunday'] == true && d['weighed_in_this_week'] != true) ...[
              const SizedBox(height: Space.gap),
              SurfaceCard(
                onTap: () async {
                  await Navigator.of(context).push(MaterialPageRoute(builder: (_) => const Scaffold(body: MoveScreen())));
                  _load();
                },
                child: Row(
                  children: [
                    const Icon(Icons.monitor_weight_outlined),
                    const SizedBox(width: 12),
                    Expanded(child: Text('Sunday weigh-in: log this week\'s weight', style: AppText.bodyStrong)),
                    const Icon(Icons.chevron_right_rounded, color: Palette.secondary),
                  ],
                ),
              ),
            ],
            const SizedBox(height: Space.section),
            Text('What did you get done?', style: AppText.title),
            const SizedBox(height: 8),
            if (total == 0) Text('No DevCareer sessions or tasks today.', style: AppText.label),
            for (final s in sessions)
              _check(s, '${s['time']} · DevCareer', s['title'] as String, () => _toggle('/v1/schedule/${s['id']}/done', s)),
            for (final t in tasks) _check(t, 'Task', t['title'] as String, () => _toggle('/v1/tasks/${t['id']}/done', t)),
            if (goals.isNotEmpty) ...[
              const SizedBox(height: Space.section),
              Text('Goals this week', style: AppText.title),
              const SizedBox(height: 8),
              for (final g in goals)
                Padding(
                  padding: const EdgeInsets.only(bottom: 10),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          Expanded(child: Text(g['name'] as String, style: AppText.body)),
                          Text(g['label'] as String, style: AppText.label),
                        ],
                      ),
                      const SizedBox(height: 6),
                      Bar((g['fraction'] as num).toDouble(), track: Palette.surface),
                    ],
                  ),
                ),
            ],
            const SizedBox(height: Space.section),
            Text('Plan tomorrow', style: AppText.title),
            const SizedBox(height: 4),
            if (tomorrowSessions.isNotEmpty)
              Padding(
                padding: const EdgeInsets.only(bottom: 6),
                child: Text('DevCareer: ${tomorrowSessions.map((s) => '${s['time']} ${s['title']}').join(', ')}', style: AppText.label),
              ),
            for (final t in tomorrowTasks)
              Dismissible(
                key: ValueKey(t['id']),
                direction: DismissDirection.endToStart,
                onDismissed: (_) async {
                  setState(() => tomorrowTasks.remove(t));
                  try {
                    await Api.instance.delete('/v1/tasks/${t['id']}');
                  } catch (_) {
                    _load();
                  }
                },
                child: Padding(
                  padding: const EdgeInsets.symmetric(vertical: 8),
                  child: Row(
                    children: [
                      const Icon(Icons.radio_button_unchecked_rounded, size: 20, color: Palette.secondary),
                      const SizedBox(width: 12),
                      Expanded(child: Text(t['title'] as String, style: AppText.body)),
                    ],
                  ),
                ),
              ),
            const SizedBox(height: 8),
            Row(
              children: [
                Expanded(
                  child: TextField(
                    controller: _newTask,
                    style: AppText.body.copyWith(fontSize: 16),
                    textInputAction: TextInputAction.done,
                    onSubmitted: (_) => _addTask(),
                    decoration: const InputDecoration(hintText: 'Add a task for tomorrow'),
                  ),
                ),
                const SizedBox(width: 10),
                RoundIconButton(icon: Icons.add_rounded, label: 'Add task', onTap: _addTask),
              ],
            ),
            const SizedBox(height: 10),
            Text('Swipe a task left to remove it. You can also tell Ichaka what to plan.', style: AppText.label),
          ],
        ],
      ),
    );
  }

  Widget _check(Map<String, dynamic> item, String kicker, String title, VoidCallback onTap) {
    final done = item['doneAt'] != null;
    return Pressable(
      onTap: onTap,
      semanticLabel: '$title, ${done ? 'done' : 'not done'}',
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 8),
        child: Row(
          children: [
            AnimatedContainer(
              duration: const Duration(milliseconds: 140),
              width: 26,
              height: 26,
              decoration: BoxDecoration(
                color: done ? Palette.text : Palette.page,
                borderRadius: BorderRadius.circular(8),
                border: Border.all(color: done ? Palette.text : Palette.tertiary, width: 1.5),
              ),
              child: done ? const Icon(Icons.check_rounded, size: 18, color: Palette.page) : null,
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(kicker, style: AppText.label),
                  Text(title, style: AppText.bodyStrong.copyWith(color: done ? Palette.secondary : Palette.text)),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}
