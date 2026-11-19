import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../config.dart';
import '../data/api.dart';
import '../ui/pressable.dart';
import '../ui/reveal.dart';
import '../ui/theme.dart';
import 'money.dart';
import 'content.dart';
import 'end_of_day.dart';
import 'jobber.dart';
import '../data/device.dart';
import '../data/sync_status.dart';
import '../data/notifications.dart';
import '../ui/widgets.dart';
import '../data/mail.dart';

class TodayScreen extends StatefulWidget {
  const TodayScreen({super.key, required this.openInbox});
  final VoidCallback openInbox;
  @override
  State<TodayScreen> createState() => _TodayScreenState();
}

class _TodayScreenState extends State<TodayScreen> {
  Map<String, dynamic>? _cards;
  Map<String, dynamic>? _money;
  List<dynamic> _act = [];
  String? _error;
  bool _firstLoad = true;

  @override
  void initState() {
    super.initState();
    SyncStatus.instance.addListener(_onSync);
    _load();
    // Pull new mail and OPay in the background; the cards reload when it finishes.
    SyncStatus.instance.run();
  }

  @override
  void dispose() {
    SyncStatus.instance.removeListener(_onSync);
    super.dispose();
  }

  void _onSync() {
    if (!mounted) return;
    setState(() {});
    if (!SyncStatus.instance.running) _load();
  }

  /// Each card on its own: one failing source doesn't hide the others.
  Future<void> _load() async {
    final failed = <String>[];
    Future<T?> one<T>(String name, Future<T> f) async {
      try {
        return await f;
      } catch (_) {
        failed.add(name);
        return null;
      }
    }

    final results = await Future.wait([
      one('cards', Api.instance.get('/v1/today/cards')),
      one('money', Api.instance.get('/v1/finance/summary')),
      one('mail', Api.instance.get('/v1/inbox', {'kind': 'hiring_reply,startup_program'})),
    ]);
    if (!mounted) return;
    setState(() {
      if (results[0] != null) _cards = results[0] as Map<String, dynamic>;
      if (results[1] != null) _money = results[1] as Map<String, dynamic>;
      if (results[2] != null) _act = ((results[2] as Map)['items'] as List).where((i) => i['notify'] == true).take(5).toList();
      _error = failed.isEmpty ? null : 'Couldn\'t load ${failed.join(', ')}. Pull to retry.';
    });
    WidgetsBinding.instance.addPostFrameCallback((_) => _firstLoad = false);
  }

  String _greeting() {
    final h = DateTime.now().hour;
    return h < 12 ? 'Good morning.' : (h < 17 ? 'Good afternoon.' : 'Good evening.');
  }

  String _date() {
    const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    final d = DateTime.now();
    return '${days[d.weekday - 1]} ${d.day} ${months[d.month - 1]}';
  }

  @override
  Widget build(BuildContext context) {
    final open = (_cards?['open'] as Map?) ?? {};
    final toAct = (open['startup_actions'] ?? 0) as int;
    final hiring = (open['hiring_replies'] ?? 0) as int;
    final sessions = ((_cards?['schedule_today'] as List?) ?? []).cast<Map<String, dynamic>>();
    final tasks = ((_cards?['tasks_today'] as List?) ?? []).cast<Map<String, dynamic>>();
    final reveal = _firstLoad && !Motion.reduced(context);
    var i = 0;
    Widget r(Widget w) => reveal ? Reveal(index: i++, child: w) : w;

    return RefreshIndicator(
      color: Palette.text,
      onRefresh: () async {
        await SyncStatus.instance.run();
        await _load();
      },
      child: ListView(
        padding: EdgeInsets.fromLTRB(Space.page, MediaQuery.of(context).padding.top + 12, Space.page, 140),
        children: [
          r(_header(toAct + hiring)),
          const SizedBox(height: Space.section),
          r(Text(_greeting(), style: AppText.headline)),
          const SizedBox(height: 6),
          r(
            Row(
              children: [
                Text(_date(), style: AppText.label),
                const Spacer(),
                if (toAct + hiring > 0)
                  Pressable(
                    onTap: widget.openInbox,
                    child: Row(
                      children: [
                        Text('${toAct + hiring} to act on', style: AppText.label.copyWith(color: Palette.text)),
                        const SizedBox(width: 4),
                        const Icon(Icons.north_east_rounded, size: 16),
                      ],
                    ),
                  ),
              ],
            ),
          ),
          const SizedBox(height: 18),
          if (_error != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 12),
              child: Text(_error!, style: AppText.label),
            ),
          if (SyncStatus.instance.problems.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(bottom: 12),
              child: SurfaceCard(
                onTap: SyncStatus.instance.running ? null : SyncStatus.instance.run,
                child: Row(
                  children: [
                    const Icon(Icons.sync_problem_rounded, size: 20),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Text(
                        '${SyncStatus.instance.problems.join('\n')}\nNumbers may be out of date. Tap to retry.',
                        style: AppText.label.copyWith(color: Palette.text),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          r(_moneyCard()),
          const SizedBox(height: Space.gap),
          r(_tiles(open)),
          const SizedBox(height: Space.gap),
          r(
            Row(
              children: [
                Expanded(child: _linkCard(Icons.nights_stay_outlined, 'End of day', 'Tick off and plan tomorrow', const EndOfDayScreen())),
                const SizedBox(width: Space.gap),
                Expanded(child: _linkCard(Icons.edit_note_rounded, 'Content', 'X drafts this week', const ContentScreen())),
              ],
            ),
          ),
          if (tasks.isNotEmpty) ...[
            const SizedBox(height: Space.section),
            r(Text('Tasks today', style: AppText.title)),
            const SizedBox(height: 8),
            for (final t in tasks) r(_taskRow(t)),
          ],
          if (sessions.isNotEmpty) ...[
            const SizedBox(height: Space.section),
            r(Text('DevCareer today', style: AppText.title)),
            const SizedBox(height: 8),
            for (final s in sessions) r(_sessionRow(s)),
          ],
          if (_act.isNotEmpty) ...[
            const SizedBox(height: Space.section),
            r(
              Row(
                children: [
                  Text('Needs you', style: AppText.title),
                  const Spacer(),
                  Pressable(
                    onTap: widget.openInbox,
                    child: Text('See all', style: AppText.label),
                  ),
                ],
              ),
            ),
            const SizedBox(height: 8),
            for (final it in _act) r(_actRow(it as Map<String, dynamic>)),
          ],
          const SizedBox(height: Space.section),
          r(const _BubbleSwitch()),
          // Only shown when this phone couldn't register for email alerts.
          ValueListenableBuilder<bool?>(
            valueListenable: Notifications.instance.pushRegistered,
            builder: (context, ok, _) => ok == false
                ? Padding(
                    padding: const EdgeInsets.only(top: Space.gap),
                    child: SurfaceCard(
                      onTap: Notifications.instance.retryPush,
                      child: Text(
                        'Email alerts aren\'t on: ${Notifications.instance.pushProblem ?? 'registration failed'} Tap to retry.',
                        style: AppText.label.copyWith(color: Palette.text),
                      ),
                    ),
                  )
                : const SizedBox.shrink(),
          ),
        ],
      ),
    );
  }

  Widget _header(int count) => Row(
    children: [
      Container(
        padding: const EdgeInsets.fromLTRB(4, 4, 14, 4),
        decoration: BoxDecoration(color: Palette.surface, borderRadius: BorderRadius.circular(Radii.pill)),
        child: Row(
          children: [
            Container(
              width: 36,
              height: 36,
              alignment: Alignment.center,
              decoration: const BoxDecoration(color: Palette.text, shape: BoxShape.circle),
              child: Text(AppConfig.ownerName[0], style: AppText.bodyStrong.copyWith(color: Palette.accent)),
            ),
            const SizedBox(width: 10),
            Text(AppConfig.ownerName, style: AppText.body),
          ],
        ),
      ),
      const Spacer(),
      Stack(
        clipBehavior: Clip.none,
        children: [
          RoundIconButton(icon: Icons.notifications_none_rounded, label: 'Inbox', onTap: widget.openInbox),
          if (count > 0)
            Positioned(
              right: 2,
              top: 2,
              child: Container(
                width: 10,
                height: 10,
                decoration: const BoxDecoration(color: Palette.alert, shape: BoxShape.circle),
              ),
            ),
        ],
      ),
    ],
  );

  Widget _moneyCard() {
    final m = _money;
    final untagged = (m?['uncategorized'] as List?)?.length ?? 0;
    return Pressable(
      onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => const MoneyScreen())),
      child: Container(
        padding: const EdgeInsets.all(20),
        decoration: BoxDecoration(color: Palette.accent, borderRadius: BorderRadius.circular(Radii.hero)),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Container(
                  width: 34,
                  height: 34,
                  decoration: const BoxDecoration(color: Palette.page, shape: BoxShape.circle),
                  child: const Icon(Icons.account_balance_wallet_outlined, size: 18),
                ),
                const Spacer(),
                if (untagged > 0)
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                    decoration: BoxDecoration(color: Palette.text, borderRadius: BorderRadius.circular(Radii.pill)),
                    child: Text('$untagged to tag', style: AppText.caption.copyWith(color: Palette.page)),
                  ),
              ],
            ),
            const SizedBox(height: 20),
            Text('Spent today', style: AppText.cardLabel),
            const SizedBox(height: 6),
            FittedBox(
              alignment: Alignment.centerLeft,
              fit: BoxFit.scaleDown,
              child: Text(m?['spent'] ?? '—', style: AppText.money),
            ),
            const SizedBox(height: 18),
            Container(height: 1, color: Palette.text.withValues(alpha: 0.08)),
            const SizedBox(height: 14),
            Text('Received today', style: AppText.cardLabel),
            const SizedBox(height: 6),
            FittedBox(
              alignment: Alignment.centerLeft,
              fit: BoxFit.scaleDown,
              child: Text(m?['received'] ?? '—', style: AppText.moneySecondary),
            ),
          ],
        ),
      ),
    );
  }

  Widget _tiles(Map open) {
    final jobs = _cards?['jobs_to_apply'] as Map?;
    final spend = _cards?['jobber_ai_spend'] as Map?;
    final url = jobs?['url'] as String?;
    return Row(
      children: [
        Expanded(
          child: _Tile(
            dot: Palette.done,
            label: 'Jobs to apply for',
            value: _cards?['jobber_open_jobs'] != null ? '${_cards!['jobber_open_jobs']}' : (jobs == null ? '—' : '${jobs['count']}'),
            trailing: const Icon(Icons.north_east_rounded, size: 16),
            onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => JobberScreen(digestUrl: url))),
          ),
        ),
        const SizedBox(width: Space.gap),
        Expanded(
          child: _Tile(
            dot: Palette.info,
            label: 'Jobber AI today',
            value: spend == null ? '—' : '\$${(spend['usd'] as num).toStringAsFixed(2)}',
          ),
        ),
        const SizedBox(width: Space.gap),
        Expanded(
          child: _Tile(dot: Palette.progress, label: 'Startup programs', value: '${open['startup_actions'] ?? 0}', onTap: widget.openInbox),
        ),
      ],
    );
  }

  Widget _linkCard(IconData icon, String title, String sub, Widget page) => SurfaceCard(
    onTap: () async {
      await Navigator.of(context).push(MaterialPageRoute(builder: (_) => page));
      _load();
    },
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Icon(icon, size: 22),
        const SizedBox(height: 10),
        Text(title, style: AppText.bodyStrong),
        Text(sub, style: AppText.label, maxLines: 1, overflow: TextOverflow.ellipsis),
      ],
    ),
  );

  Widget _taskRow(Map<String, dynamic> t) {
    final done = t['doneAt'] != null;
    return Pressable(
      onTap: () async {
        HapticFeedback.selectionClick();
        setState(() => t['doneAt'] = done ? null : 'now');
        try {
          await Api.instance.post('/v1/tasks/${t['id']}/done', {'done': !done});
        } catch (_) {
          if (mounted) setState(() => t['doneAt'] = done ? 'now' : null);
        }
      },
      semanticLabel: '${t['title']}, ${done ? 'done' : 'not done'}',
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 8),
        child: Row(
          children: [
            Icon(done ? Icons.check_circle_rounded : Icons.radio_button_unchecked_rounded, color: done ? Palette.done : Palette.secondary),
            const SizedBox(width: 12),
            Expanded(
              child: Text(t['title'] as String, style: AppText.bodyStrong.copyWith(color: done ? Palette.secondary : Palette.text)),
            ),
          ],
        ),
      ),
    );
  }

  Widget _sessionRow(Map<String, dynamic> s) {
    final done = s['doneAt'] != null;
    return Pressable(
      onTap: () async {
        HapticFeedback.selectionClick();
        setState(() => s['doneAt'] = done ? null : 'now'); // optimistic
        try {
          await Api.instance.post('/v1/schedule/${s['id']}/done', {'done': !done});
          Notifications.instance.scheduleTimetable();
        } catch (_) {
          if (mounted) setState(() => s['doneAt'] = done ? 'now' : null);
        }
      },
      semanticLabel: '${s['title']}, ${done ? 'done' : 'not done'}',
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 8),
        child: Row(
          children: [
            Container(
              width: 40,
              height: 40,
              alignment: Alignment.center,
              decoration: BoxDecoration(color: done ? Palette.done : Palette.surface, shape: BoxShape.circle),
              child: Icon(done ? Icons.check_rounded : Icons.school_outlined, size: 18),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text('${s['time']}${s['tentative'] == true ? ' · tentative' : ''}', style: AppText.label),
                  Text(s['title'] as String, style: AppText.bodyStrong, maxLines: 1, overflow: TextOverflow.ellipsis),
                  if (s['detail'] != null) Text(s['detail'] as String, style: AppText.label, maxLines: 2, overflow: TextOverflow.ellipsis),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  // Needs-you mail stays here until it's marked done in the Inbox (or archived in Gmail).
  Widget _actRow(Map<String, dynamic> it) => Pressable(
    onTap: () => openEmail(it),
    child: Padding(
      padding: const EdgeInsets.symmetric(vertical: 8),
      child: Row(
        children: [
          Container(
            width: 40,
            height: 40,
            decoration: const BoxDecoration(color: Palette.surface, shape: BoxShape.circle),
            child: Icon(it['kind'] == 'hiring_reply' ? Icons.work_outline_rounded : Icons.rocket_launch_outlined, size: 18),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(it['fromName'] ?? '', style: AppText.label, maxLines: 1, overflow: TextOverflow.ellipsis),
                Text(it['subject'] ?? '', style: AppText.bodyStrong, maxLines: 1, overflow: TextOverflow.ellipsis),
              ],
            ),
          ),
        ],
      ),
    ),
  );
}

class _Tile extends StatelessWidget {
  const _Tile({required this.dot, required this.label, required this.value, this.trailing, this.onTap});
  final Color dot;
  final String label;
  final String value;
  final Widget? trailing;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final tile = Container(
      height: 112,
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(color: Palette.surface, borderRadius: BorderRadius.circular(Radii.tile)),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Container(
                width: 22,
                height: 22,
                decoration: BoxDecoration(color: dot, shape: BoxShape.circle),
              ),
              const Spacer(),
              if (trailing != null) trailing!,
            ],
          ),
          const SizedBox(height: 8),
          Text(label, style: AppText.caption, maxLines: 2),
          const Spacer(),
          Text(value, style: AppText.number),
        ],
      ),
    );
    return onTap == null ? tile : Pressable(onTap: onTap, child: tile);
  }
}

/// Turns the Ichaka bubble over other apps on or off. Needs Android's "Display over other apps".
class _BubbleSwitch extends StatefulWidget {
  const _BubbleSwitch();
  @override
  State<_BubbleSwitch> createState() => _BubbleSwitchState();
}

class _BubbleSwitchState extends State<_BubbleSwitch> with WidgetsBindingObserver {
  static const _key = 'bubble.overApps';
  bool _on = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    SharedPreferences.getInstance().then((p) => mounted ? setState(() => _on = p.getBool(_key) ?? false) : null);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  // Coming back from Settings after granting the permission: start the bubble.
  @override
  void didChangeAppLifecycleState(AppLifecycleState s) async {
    if (s == AppLifecycleState.resumed && _on && await Device.instance.canDrawOverlays()) Device.instance.showBubble();
  }

  Future<void> _set(bool v) async {
    setState(() => _on = v);
    (await SharedPreferences.getInstance()).setBool(_key, v);
    if (!v) return Device.instance.hideBubble();
    if (await Device.instance.canDrawOverlays()) {
      await Device.instance.showBubble();
    } else {
      await Device.instance.openOverlaySettings();
    }
  }

  @override
  Widget build(BuildContext context) => SurfaceCard(
    child: Row(
      children: [
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text('Ichaka over other apps', style: AppText.bodyStrong),
              Text('A bubble on top of any app. Tap it to talk.', style: AppText.label),
            ],
          ),
        ),
        Switch(value: _on, onChanged: _set, activeThumbColor: Palette.page, activeTrackColor: Palette.text),
      ],
    ),
  );
}
