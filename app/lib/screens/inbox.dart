import 'package:flutter/material.dart';

import '../data/api.dart';
import '../data/mail.dart';
import '../ui/pressable.dart';
import '../ui/theme.dart';

class InboxScreen extends StatefulWidget {
  const InboxScreen({super.key});
  @override
  State<InboxScreen> createState() => InboxScreenState();
}

class InboxScreenState extends State<InboxScreen> {
  static const _filters = {'Needs you': 'hiring_reply,startup_program', 'Bent': 'bent_join_request,bent_application', 'All': ''};
  String _filter = 'Needs you';
  List<dynamic> _items = [];
  String? _error;
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> load() => _load();

  Future<void> _load() async {
    final kind = _filters[_filter]!;
    try {
      final r = await Api.instance.get('/v1/inbox', kind.isEmpty ? null : {'kind': kind}) as Map<String, dynamic>;
      if (mounted)
        setState(() {
          _items = r['items'] as List;
          _error = null;
          _loading = false;
        });
    } catch (e) {
      if (mounted)
        setState(() {
          _error = e is ApiException ? e.message : 'Couldn\'t load.';
          _loading = false;
        });
    }
  }

  Future<void> _done(Map<String, dynamic> it) async {
    setState(() => _items.remove(it));
    try {
      await Api.instance.post('/v1/inbox/${it['id']}/done', {'done': true});
    } catch (_) {
      if (mounted) setState(() => _items.insert(0, it));
    }
  }

  @override
  Widget build(BuildContext context) => RefreshIndicator(
    color: Palette.text,
    onRefresh: () async {
      try {
        await Api.instance.post('/v1/sync');
      } catch (_) {}
      await _load();
    },
    child: ListView(
      padding: EdgeInsets.fromLTRB(Space.page, MediaQuery.of(context).padding.top + 12, Space.page, 140),
      children: [
        Text('Inbox', style: AppText.headline),
        const SizedBox(height: 16),
        Wrap(
          spacing: 8,
          children: [
            for (final f in _filters.keys)
              Pressable(
                onTap: () {
                  if (_filter == f) return;
                  setState(() {
                    _filter = f;
                    _loading = true;
                  });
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
        if (!_loading && _items.isEmpty && _error == null)
          Padding(
            padding: const EdgeInsets.only(top: 40),
            child: Center(child: Text('Nothing here.', style: AppText.label)),
          ),
        for (final it in _items) _row(it as Map<String, dynamic>),
      ],
    ),
  );

  Widget _row(Map<String, dynamic> it) {
    final (icon, color) = switch (it['kind']) {
      'hiring_reply' => (Icons.work_outline_rounded, Palette.done),
      'startup_program' => (Icons.rocket_launch_outlined, Palette.progress),
      'bent_join_request' => (Icons.person_add_alt_rounded, Palette.info),
      'bent_application' => (Icons.badge_outlined, Palette.info),
      _ => (Icons.mail_outline_rounded, Palette.surfacePressed),
    };
    return Dismissible(
      key: ValueKey(it['id']),
      direction: DismissDirection.endToStart,
      onDismissed: (_) => _done(it),
      background: Container(
        alignment: Alignment.centerRight,
        padding: const EdgeInsets.only(right: 20),
        child: Text('Done', style: AppText.label.copyWith(color: Palette.text)),
      ),
      child: Pressable(
        onTap: () async {
          setState(() => _items.remove(it));
          await openEmail(it);
        },
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: 10),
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
                        Text(it['account'] == 'work' ? 'Work' : 'Personal', style: AppText.caption),
                      ],
                    ),
                    Text(it['subject'] ?? '', style: AppText.bodyStrong, maxLines: 2, overflow: TextOverflow.ellipsis),
                    if ((it['summary'] ?? '') != '' && it['summary'] != it['subject'])
                      Text(it['summary'], style: AppText.label, maxLines: 2, overflow: TextOverflow.ellipsis),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
