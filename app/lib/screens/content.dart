import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

import '../assistant/controller.dart';
import '../data/api.dart';
import '../ui/pressable.dart';
import '../ui/theme.dart';
import '../ui/widgets.dart';

/// Content calendar (sub page of Today): X post drafts by day. "Open X with draft" opens X's composer
/// with the text filled in; you post it yourself. Ichaka can write ideas (from the web when it needs facts).
class ContentScreen extends StatefulWidget {
  const ContentScreen({super.key});
  @override
  State<ContentScreen> createState() => _ContentScreenState();
}

class _ContentScreenState extends State<ContentScreen> {
  List<Map<String, dynamic>>? _items;
  String _today = isoDay(DateTime.now());
  late String _day = _today;
  String? _error;

  @override
  void initState() {
    super.initState();
    AssistantController.instance.setPage('Content');
    _load();
  }

  @override
  void dispose() {
    AssistantController.instance.setPage('Today');
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final r = await Api.instance.get('/v1/drafts') as Map<String, dynamic>;
      if (mounted)
        setState(
          () => (_items = (r['items'] as List).cast<Map<String, dynamic>>(), _today = r['today'] as String? ?? _today, _error = null),
        );
    } catch (e) {
      if (mounted) setState(() => _error = e is ApiException ? e.message : 'Couldn\'t load.');
    }
  }

  List<String> get _week {
    final start = DateTime.parse(_today);
    return [for (var i = 0; i < 7; i++) isoDay(start.add(Duration(days: i)))];
  }

  Future<void> _openX(Map<String, dynamic> d) async {
    await launchUrl(
      Uri.parse('https://x.com/intent/post?text=${Uri.encodeComponent(d['text'] as String)}'),
      mode: LaunchMode.externalApplication,
    );
    if (!mounted) return;
    final posted = await showFormSheet<bool>(
      context,
      title: 'Did you post it?',
      builder: (ctx) => Column(
        children: [
          PillButton('Yes, mark as posted', onTap: () => Navigator.pop(ctx, true)),
          const SizedBox(height: 10),
          PillButton('Not yet', primary: false, onTap: () => Navigator.pop(ctx, false)),
        ],
      ),
    );
    if (posted == true) {
      await Api.instance.post('/v1/drafts/${d['id']}', {'posted': true});
      _load();
    }
  }

  Future<void> _edit([Map<String, dynamic>? d]) async {
    final text = TextEditingController(text: d?['text'] as String? ?? '');
    var date = d?['date'] as String? ?? _day;
    await showFormSheet<void>(
      context,
      title: d == null ? 'New draft' : 'Edit draft',
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, set) => SaveForm(
          fields: [
            ListenableBuilder(
              listenable: text,
              builder: (_, _) => Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  TextField(
                    controller: text,
                    autofocus: true,
                    minLines: 4,
                    maxLines: 10,
                    style: AppText.body.copyWith(fontSize: 16),
                    decoration: const InputDecoration(hintText: 'What do you want to post?'),
                  ),
                  const SizedBox(height: 6),
                  Text(
                    '${text.text.length} / 280',
                    style: AppText.label.copyWith(color: text.text.length > 280 ? const Color(0xFFB4233C) : Palette.secondary),
                  ),
                ],
              ),
            ),
            const SizedBox(height: 12),
            Text('Day', style: AppText.caption),
            const SizedBox(height: 6),
            ChoicePills<String>(
              options: {for (final w in _week) w: w == _today ? 'Today' : shortDate(w)},
              value: date,
              onChanged: (v) => set(() => date = v),
            ),
          ],
          action: 'Save draft',
          onSave: () async {
            if (text.text.trim().isEmpty) return 'Write something first.';
            if (d == null) {
              await Api.instance.post('/v1/drafts', {'text': text.text.trim(), 'date': date});
            } else {
              await Api.instance.post('/v1/drafts/${d['id']}', {'text': text.text.trim(), 'date': date});
            }
            _load();
            return null;
          },
          secondary: d == null
              ? null
              : PillButton(
                  'Delete draft',
                  primary: false,
                  onTap: () async {
                    Navigator.pop(ctx);
                    await Api.instance.delete('/v1/drafts/${d['id']}');
                    _load();
                  },
                ),
        ),
      ),
    );
  }

  Future<void> _ideas() async {
    final topic = TextEditingController();
    final chosen = await showFormSheet<String>(
      context,
      title: 'Draft ideas',
      builder: (ctx) => _Ideas(topic: topic),
    );
    if (chosen != null && mounted) {
      await Api.instance.post('/v1/drafts', {'text': chosen, 'date': _day});
      _load();
    }
  }

  @override
  Widget build(BuildContext context) {
    final items = _items ?? [];
    final forDay = items.where((d) => d['date'] == _day).toList();
    return Scaffold(
      body: PageList(
        onRefresh: _load,
        topGap: 8,
        children: [
          Row(
            children: [
              RoundIconButton(icon: Icons.chevron_left_rounded, label: 'Back', onTap: () => Navigator.pop(context)),
              const Spacer(),
              Text('Content calendar', style: AppText.title),
              const Spacer(),
              const SizedBox(width: 44),
            ],
          ),
          const SizedBox(height: Space.section),
          SizedBox(
            height: 72,
            child: ListView(
              scrollDirection: Axis.horizontal,
              children: [
                for (final w in _week)
                  Padding(
                    padding: const EdgeInsets.only(right: 8),
                    child: Pressable(
                      onTap: () => setState(() => _day = w),
                      semanticLabel: shortDate(w),
                      child: Container(
                        width: 58,
                        decoration: BoxDecoration(
                          color: w == _day ? Palette.text : Palette.surface,
                          borderRadius: BorderRadius.circular(Radii.tile),
                        ),
                        child: Column(
                          mainAxisAlignment: MainAxisAlignment.center,
                          children: [
                            Text(
                              shortDate(w).split(' ')[0],
                              style: AppText.label.copyWith(color: w == _day ? Palette.page : Palette.secondary),
                            ),
                            const SizedBox(height: 2),
                            Text(
                              '${DateTime.parse(w).day}',
                              style: AppText.number.copyWith(color: w == _day ? Palette.page : Palette.text),
                            ),
                            if (items.any((d) => d['date'] == w && d['postedAt'] == null))
                              Container(
                                width: 5,
                                height: 5,
                                margin: const EdgeInsets.only(top: 3),
                                decoration: BoxDecoration(color: w == _day ? Palette.accent : Palette.progress, shape: BoxShape.circle),
                              ),
                          ],
                        ),
                      ),
                    ),
                  ),
              ],
            ),
          ),
          const SizedBox(height: Space.gap),
          if (_error != null) Text(_error!, style: AppText.label),
          if (_items != null && forDay.isEmpty)
            SurfaceCard(
              child: Text(
                'Nothing planned for ${_day == _today ? 'today' : shortDate(_day)}.',
                style: AppText.body.copyWith(color: Palette.secondary),
              ),
            ),
          for (final d in forDay) ...[
            SurfaceCard(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Text(d['date'] == _today ? 'Today' : shortDate(d['date'] as String), style: AppText.caption),
                      const Spacer(),
                      Container(
                        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                        decoration: BoxDecoration(
                          color: d['postedAt'] != null ? Palette.done : Palette.accent,
                          borderRadius: BorderRadius.circular(Radii.pill),
                        ),
                        child: Text(d['postedAt'] != null ? 'Posted' : 'Draft', style: AppText.caption.copyWith(color: Palette.text)),
                      ),
                    ],
                  ),
                  const SizedBox(height: 8),
                  Text(d['text'] as String, style: AppText.body),
                  const SizedBox(height: 12),
                  Row(
                    children: [
                      if (d['postedAt'] == null) ...[
                        Expanded(child: PillButton('Open X with draft', onTap: () => _openX(d))),
                        const SizedBox(width: 10),
                      ],
                      Expanded(child: PillButton('Edit', primary: false, onTap: () => _edit(d))),
                    ],
                  ),
                ],
              ),
            ),
            const SizedBox(height: 10),
          ],
          const SizedBox(height: Space.gap),
          Row(
            children: [
              Expanded(
                child: PillButton('New draft', icon: Icons.edit_outlined, onTap: () => _edit()),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: PillButton('Ideas', primary: false, icon: Icons.auto_awesome_outlined, onTap: _ideas),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

/// Ask Ichaka for three drafts on a topic; tap one to keep it.
class _Ideas extends StatefulWidget {
  const _Ideas({required this.topic});
  final TextEditingController topic;
  @override
  State<_Ideas> createState() => _IdeasState();
}

class _IdeasState extends State<_Ideas> {
  List<String>? _drafts;
  bool _busy = false;
  String? _error;

  Future<void> _go() async {
    if (widget.topic.text.trim().length < 2) return;
    setState(() => (_busy = true, _error = null));
    try {
      final r =
          await Api.instance.post('/v1/drafts/suggest', {'topic': widget.topic.text.trim()}, const Duration(seconds: 120))
              as Map<String, dynamic>;
      if (mounted) setState(() => (_drafts = (r['drafts'] as List).cast<String>(), _busy = false));
    } catch (e) {
      if (mounted) setState(() => (_busy = false, _error = e is ApiException ? e.message : 'Couldn\'t write drafts.'));
    }
  }

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      Field(label: 'Topic', controller: widget.topic, autofocus: true, hint: 'e.g. what building Ichaka taught me'),
      const SizedBox(height: 12),
      PillButton('Write 3 drafts', busy: _busy, onTap: _go),
      if (_error != null)
        Padding(
          padding: const EdgeInsets.only(top: 8),
          child: Text(_error!, style: AppText.label),
        ),
      for (final d in _drafts ?? <String>[]) ...[
        const SizedBox(height: 10),
        SurfaceCard(
          onTap: () => Navigator.pop(context, d),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(d, style: AppText.body),
              const SizedBox(height: 6),
              Text('Tap to keep · ${d.length} characters', style: AppText.label),
            ],
          ),
        ),
      ],
    ],
  );
}
