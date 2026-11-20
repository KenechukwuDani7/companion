import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../data/api.dart';
import '../data/mail.dart';
import '../data/sync_status.dart';
import '../ui/pressable.dart';
import '../ui/theme.dart';
import '../ui/widgets.dart';

class InboxScreen extends StatefulWidget {
  const InboxScreen({super.key});
  @override
  State<InboxScreen> createState() => InboxScreenState();
}

class InboxScreenState extends State<InboxScreen> {
  static const _filters = {'Needs you': 'hiring_reply,startup_program', 'Bent': 'bent_join_request,bent_application', 'All': ''};
  String _filter = 'Needs you';
  List<Map<String, dynamic>> _items = [];
  String? _error;
  bool _loading = true;
  int _request = 0; // only the newest request may update the list

  @override
  void initState() {
    super.initState();
    SyncStatus.instance.addListener(_onSync);
    _load();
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

  Future<void> load() => _load();

  Future<void> _load() async {
    final mine = ++_request;
    final filter = _filter;
    final kind = _filters[filter]!;
    try {
      final r = await Api.instance.get('/v1/inbox', kind.isEmpty ? null : {'kind': kind}) as Map<String, dynamic>;
      if (!mounted || mine != _request) return;
      setState(() => (_items = (r['items'] as List).cast<Map<String, dynamic>>(), _error = null, _loading = false));
    } catch (e) {
      if (!mounted || mine != _request) return;
      setState(() => (_error = e is ApiException ? e.message : 'Couldn\'t load.', _loading = false));
    }
  }

  Future<void> _done(Map<String, dynamic> it) async {
    HapticFeedback.selectionClick();
    final i = _items.indexOf(it);
    setState(() => _items.remove(it));
    var undone = false;
    final messenger = ScaffoldMessenger.of(context);
    messenger.hideCurrentSnackBar();
    messenger.showSnackBar(
      SnackBar(
        content: Text('Marked done: ${it['subject'] ?? ''}', maxLines: 1, overflow: TextOverflow.ellipsis),
        // Flutter keeps snackbars with an action up until tapped unless told otherwise.
        persist: false,
        duration: const Duration(seconds: 5),
        action: SnackBarAction(
          label: 'Undo',
          onPressed: () async {
            undone = true;
            if (mounted) setState(() => _items.insert(i.clamp(0, _items.length), it));
            try {
              await Api.instance.post('/v1/inbox/${it['id']}/done', {'done': false});
            } catch (_) {}
          },
        ),
      ),
    );
    try {
      await Api.instance.post('/v1/inbox/${it['id']}/done', {'done': true});
    } catch (_) {
      if (mounted && !undone) {
        setState(() => _items.insert(i.clamp(0, _items.length), it));
        messenger.showSnackBar(const SnackBar(content: Text('Couldn\'t mark it done. Try again.')));
      }
    }
  }

  Future<void> _open(Map<String, dynamic> it) async {
    final action = needsAction(it);
    // Info mail leaves the list once opened; mail that needs action stays until you tap Done.
    if (!action) setState(() => _items.remove(it));
    final ok = await openEmail(it);
    if (!mounted) return;
    if (!ok) {
      if (!action) setState(() => _items.insert(0, it));
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Couldn\'t open Gmail.')));
    } else if (action) {
      setState(() => it['readAt'] = 'now');
    }
  }

  @override
  Widget build(BuildContext context) {
    final sync = SyncStatus.instance;
    return RefreshIndicator(
      color: Palette.text,
      onRefresh: sync.run,
      child: ListView(
        padding: EdgeInsets.fromLTRB(Space.page, MediaQuery.of(context).padding.top + 12, Space.page, 140),
        children: [
          const PageTitle('Inbox'),
          const SizedBox(height: 16),
          if (sync.problems.isNotEmpty) ...[
            SurfaceCard(
              onTap: sync.running ? null : sync.run,
              child: Row(
                children: [
                  const Icon(Icons.sync_problem_rounded, size: 20),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Text('${sync.problems.join('\n')}\nTap to retry.', style: AppText.label.copyWith(color: Palette.text)),
                  ),
                ],
              ),
            ),
            const SizedBox(height: 12),
          ],
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              for (final f in _filters.keys)
                Pressable(
                  selected: _filter == f,
                  semanticLabel: f,
                  onTap: () {
                    if (_filter == f) return;
                    setState(() => (_filter = f, _loading = true, _items = []));
                    _load();
                  },
                  child: Container(
                    padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 9),
                    decoration: BoxDecoration(
                      color: _filter == f ? Palette.text : Palette.surface,
                      borderRadius: BorderRadius.circular(Radii.pill),
                    ),
                    child: Text(f, style: AppText.label.copyWith(color: _filter == f ? Palette.page : Palette.text)),
                  ),
                ),
            ],
          ),
          const SizedBox(height: 12),
          if (_error != null) Text(_error!, style: AppText.label),
          if (_loading)
            const Padding(
              padding: EdgeInsets.only(top: 40),
              child: Center(child: CircularProgressIndicator(strokeWidth: 2, color: Palette.text)),
            ),
          if (!_loading && _items.isEmpty && _error == null)
            Padding(
              padding: const EdgeInsets.only(top: 40),
              child: Center(child: Text('Nothing here.', style: AppText.label)),
            ),
          if (!_loading)
            for (final it in _items) _row(it),
        ],
      ),
    );
  }

  Widget _row(Map<String, dynamic> it) {
    final (icon, color) = switch (it['kind']) {
      'hiring_reply' => (Icons.work_outline_rounded, Palette.done),
      'startup_program' => (Icons.rocket_launch_outlined, Palette.progress),
      'bent_join_request' => (Icons.person_add_alt_rounded, Palette.info),
      'bent_application' => (Icons.badge_outlined, Palette.info),
      _ => (Icons.mail_outline_rounded, Palette.surfacePressed),
    };
    final read = it['readAt'] != null;
    return Dismissible(
      key: ValueKey(it['id']),
      direction: DismissDirection.endToStart,
      onDismissed: (_) => _done(it),
      background: Container(
        alignment: Alignment.centerRight,
        padding: const EdgeInsets.only(right: 20),
        child: Text('Done', style: AppText.label.copyWith(color: Palette.text)),
      ),
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 6),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Expanded(
              child: Pressable(
                onTap: () => _open(it),
                semanticLabel: 'Open ${it['subject'] ?? 'email'} in Gmail',
                child: Padding(
                  padding: const EdgeInsets.symmetric(vertical: 4),
                  child: Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Container(
                        width: 40,
                        height: 40,
                        decoration: BoxDecoration(color: color, shape: BoxShape.circle),
                        child: Icon(icon, size: 18),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Row(
                              children: [
                                Expanded(
                                  child: Text(it['fromName'] ?? '', style: AppText.label, maxLines: 1, overflow: TextOverflow.ellipsis),
                                ),
                                Text('${read ? 'Read · ' : ''}${it['account'] == 'work' ? 'Work' : 'Personal'}', style: AppText.caption),
                              ],
                            ),
                            Text(
                              it['subject'] ?? '',
                              style: AppText.bodyStrong.copyWith(color: read ? Palette.secondary : Palette.text),
                              maxLines: 2,
                              overflow: TextOverflow.ellipsis,
                            ),
                            if ((it['summary'] ?? '') != '' && it['summary'] != it['subject'])
                              Text(it['summary'], style: AppText.label, maxLines: 2, overflow: TextOverflow.ellipsis),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ),
            // Visible Done button: works with TalkBack and a keyboard, not just a swipe.
            Pressable(
              onTap: () => _done(it),
              semanticLabel: 'Mark done',
              child: const SizedBox(width: 44, height: 48, child: Icon(Icons.check_circle_outline_rounded, color: Palette.secondary)),
            ),
          ],
        ),
      ),
    );
  }
}
