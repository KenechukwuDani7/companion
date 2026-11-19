import 'dart:convert';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../assistant/controller.dart';
import '../data/api.dart';
import '../data/notifications.dart';
import '../ui/pressable.dart';
import '../ui/theme.dart';
import '../ui/widgets.dart';

const _months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/// DevCareer timetable (sub page of Goals): import the curriculum PDF or text, check what was found,
/// then the sessions show here and on Today on their day.
class ScheduleScreen extends StatefulWidget {
  const ScheduleScreen({super.key});
  @override
  State<ScheduleScreen> createState() => _ScheduleScreenState();
}

class _ScheduleScreenState extends State<ScheduleScreen> {
  List<Map<String, dynamic>>? _saved;
  String _today = isoDay(DateTime.now());
  bool _showPast = false;
  String? _error;

  // Import preview
  List<Map<String, dynamic>>? _found;
  List<Map<String, dynamic>> _dropped = [];
  final _picked = <String>{};
  bool _reading = false;
  bool _saving = false;

  @override
  void initState() {
    super.initState();
    AssistantController.instance.setPage('DevCareer timetable');
    _load();
  }

  @override
  void dispose() {
    AssistantController.instance.setPage('Goals');
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final r = await Api.instance.get('/v1/schedule') as Map<String, dynamic>;
      if (!mounted) return;
      setState(() {
        _saved = (r['items'] as List).cast<Map<String, dynamic>>();
        _today = r['today'] as String? ?? _today;
        _error = null;
      });
    } catch (e) {
      if (mounted) setState(() => _error = e is ApiException ? e.message : 'Couldn\'t load.');
    }
  }

  Future<void> _read(Map<String, dynamic> body) async {
    setState(() => (_reading = true, _error = null));
    try {
      final r =
          await Api.instance.post('/v1/schedule/extract', {...body, 'source': 'devcareer'}, const Duration(seconds: 180))
              as Map<String, dynamic>;
      final items = (r['items'] as List).cast<Map<String, dynamic>>();
      if (!mounted) return;
      setState(() {
        _found = items;
        _dropped = (r['dropped'] as List? ?? []).cast<Map<String, dynamic>>();
        // Everything from today on is ticked; past items start unticked.
        _picked
          ..clear()
          ..addAll(items.where((i) => (i['date'] as String).compareTo(_today) >= 0).map((i) => i['id'] as String));
        _reading = false;
      });
    } catch (e) {
      if (mounted) setState(() => (_reading = false, _error = e is ApiException ? e.message : 'Couldn\'t read it. Try again.'));
    }
  }

  Future<void> _uploadPdf() async {
    final f = await FilePicker.pickFile(type: FileType.custom, allowedExtensions: ['pdf']);
    if (f == null) return;
    final bytes = await f.xFile.readAsBytes();
    if (bytes.length > 10 * 1024 * 1024) return setState(() => _error = '${f.name} is over 10 MB.');
    await _read({
      'pdf': {'name': f.name, 'data': base64Encode(bytes)},
    });
  }

  Future<void> _pasteText() async {
    final c = TextEditingController();
    final text = await showFormSheet<String>(
      context,
      title: 'Paste the timetable',
      builder: (ctx) => Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          TextField(
            controller: c,
            autofocus: true,
            minLines: 6,
            maxLines: 12,
            style: AppText.body.copyWith(fontSize: 16),
            decoration: const InputDecoration(hintText: 'Dates, days and topics…'),
          ),
          const SizedBox(height: 16),
          PillButton('Read it', onTap: () => Navigator.pop(ctx, c.text)),
        ],
      ),
    );
    if (text != null && text.trim().length >= 20) await _read({'text': text});
  }

  Future<void> _save() async {
    final items = _found!.where((i) => _picked.contains(i['id'])).toList();
    if (items.isEmpty) return;
    setState(() => _saving = true);
    try {
      await Api.instance.post('/v1/schedule', {'items': items, 'replace_source': 'devcareer'});
      if (!mounted) return;
      setState(() => (_found = null, _saving = false));
      await _load();
    } catch (e) {
      if (mounted) setState(() => (_saving = false, _error = e is ApiException ? e.message : 'Couldn\'t save.'));
    }
  }

  Future<void> _toggleDone(Map<String, dynamic> it) async {
    HapticFeedback.selectionClick();
    final done = it['doneAt'] == null;
    setState(() => it['doneAt'] = done ? 'now' : null); // optimistic
    try {
      await Api.instance.post('/v1/schedule/${it['id']}/done', {'done': done});
      Notifications.instance.scheduleTimetable(); // a ticked session's reminder is dropped
    } catch (_) {
      if (mounted) setState(() => it['doneAt'] = done ? null : 'now');
    }
  }

  @override
  Widget build(BuildContext context) {
    final found = _found;
    return Scaffold(
      body: PageList(
        onRefresh: _load,
        topGap: 8,
        children: [
          Row(
            children: [
              RoundIconButton(icon: Icons.chevron_left_rounded, label: 'Back', onTap: () => Navigator.pop(context)),
              const Spacer(),
              Text('DevCareer timetable', style: AppText.title),
              const Spacer(),
              const SizedBox(width: 44),
            ],
          ),
          const SizedBox(height: Space.section),
          if (_error != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 12),
              child: Text(_error!, style: AppText.label.copyWith(color: const Color(0xFFB4233C))),
            ),
          if (_reading)
            HeroCard(
              child: Row(
                children: [
                  const SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2, color: Palette.text)),
                  const SizedBox(width: 14),
                  Expanded(child: Text('Reading the timetable. This takes up to a minute.', style: AppText.body)),
                ],
              ),
            )
          else if (found != null)
            ..._preview(found)
          else ...[
            if (_saved != null && _saved!.isEmpty) ..._importCard(first: true),
            if (_saved != null && _saved!.isNotEmpty) ..._list(_saved!),
          ],
        ],
      ),
    );
  }

  List<Widget> _importCard({required bool first}) => [
    if (first) ...[
      Text(
        'Bring in the No-Code channel curriculum. Each session then shows on Today on its day.',
        style: AppText.body.copyWith(color: Palette.secondary),
      ),
      const SizedBox(height: 16),
    ],
    Row(
      children: [
        Expanded(
          child: PillButton('Upload PDF', icon: Icons.picture_as_pdf_outlined, primary: first, onTap: _uploadPdf),
        ),
        const SizedBox(width: Space.gap),
        Expanded(child: PillButton('Paste text', primary: false, onTap: _pasteText)),
      ],
    ),
  ];

  List<Widget> _preview(List<Map<String, dynamic>> items) => [
    Text('Found ${items.length} item${items.length == 1 ? '' : 's'}', style: AppText.title),
    const SizedBox(height: 4),
    Text('Tick what to add. Items with no time in the document are set to 9:00. Past dates start unticked.', style: AppText.label),
    if (_dropped.isNotEmpty) ...[
      const SizedBox(height: 8),
      Text(
        'Left out because they didn\'t check out: ${_dropped.map((d) => '${d['title']} (${d['reason']})').join('; ')}',
        style: AppText.label,
      ),
    ],
    const SizedBox(height: 12),
    ..._grouped(items, (it) => _checkRow(it)),
    const SizedBox(height: Space.gap),
    PillButton('Add ${_picked.length} to timetable', busy: _saving, onTap: _picked.isEmpty ? null : _save),
    const SizedBox(height: 10),
    PillButton('Cancel', primary: false, onTap: () => setState(() => _found = null)),
  ];

  List<Widget> _list(List<Map<String, dynamic>> all) {
    final upcoming = all.where((i) => (i['date'] as String).compareTo(_today) >= 0).toList();
    final past = all.where((i) => (i['date'] as String).compareTo(_today) < 0).toList();
    return [
      if (upcoming.isEmpty) Text('Nothing left on the timetable.', style: AppText.label),
      ..._grouped(upcoming, (it) => _itemRow(it)),
      if (past.isNotEmpty) ...[
        const SizedBox(height: 8),
        Pressable(
          onTap: () => setState(() => _showPast = !_showPast),
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: 10),
            child: Text(
              _showPast ? 'Hide past (${past.length})' : 'Show past (${past.length})',
              style: AppText.label.copyWith(color: Palette.text),
            ),
          ),
        ),
        if (_showPast) ..._grouped(past, (it) => _itemRow(it)),
      ],
      const SizedBox(height: Space.section),
      Text('New timetable? Importing replaces this one.', style: AppText.label),
      const SizedBox(height: 10),
      ..._importCard(first: false),
    ];
  }

  /// Items under month headings.
  List<Widget> _grouped(List<Map<String, dynamic>> items, Widget Function(Map<String, dynamic>) row) {
    final out = <Widget>[];
    String? month;
    for (final it in items) {
      final d = DateTime.parse(it['date'] as String);
      final m = '${_months[d.month - 1]} ${d.year}';
      if (m != month) {
        month = m;
        out.add(
          Padding(
            padding: const EdgeInsets.only(top: 14, bottom: 6),
            child: Text(m, style: AppText.caption),
          ),
        );
      }
      out.add(Padding(padding: const EdgeInsets.only(bottom: 8), child: row(it)));
    }
    return out;
  }

  Widget _kindDot(String kind) => Container(
    width: 10,
    height: 10,
    decoration: BoxDecoration(
      color: switch (kind) {
        'event' => Palette.info,
        'deadline' => Palette.alert,
        _ => Palette.done,
      },
      shape: BoxShape.circle,
    ),
  );

  Widget _body(Map<String, dynamic> it, {bool faded = false}) {
    final today = it['date'] == _today;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            _kindDot(it['kind'] as String),
            const SizedBox(width: 8),
            Text(
              '${today ? 'Today' : shortDate(it['date'] as String)} · ${it['time']}',
              style: AppText.label.copyWith(color: today ? Palette.text : Palette.secondary),
            ),
            if (it['tentative'] == true) ...[const SizedBox(width: 6), Text('· tentative', style: AppText.label)],
          ],
        ),
        const SizedBox(height: 4),
        Text(it['title'] as String, style: AppText.bodyStrong.copyWith(color: faded ? Palette.secondary : Palette.text)),
        if (it['detail'] != null) ...[
          const SizedBox(height: 2),
          Text(it['detail'] as String, style: AppText.label, maxLines: 3, overflow: TextOverflow.ellipsis),
        ],
      ],
    );
  }

  Widget _checkRow(Map<String, dynamic> it) {
    final on = _picked.contains(it['id']);
    return SurfaceCard(
      onTap: () => setState(() => on ? _picked.remove(it['id']) : _picked.add(it['id'] as String)),
      child: Row(
        children: [
          Expanded(child: _body(it, faded: !on)),
          const SizedBox(width: 12),
          _box(on),
        ],
      ),
    );
  }

  Widget _itemRow(Map<String, dynamic> it) {
    final done = it['doneAt'] != null;
    return SurfaceCard(
      onTap: () => _toggleDone(it),
      child: Row(
        children: [
          Expanded(child: _body(it, faded: done)),
          const SizedBox(width: 12),
          Semantics(label: done ? 'Done' : 'Mark done', child: _box(done)),
        ],
      ),
    );
  }

  Widget _box(bool on) => AnimatedContainer(
    duration: const Duration(milliseconds: 140),
    curve: Motion.easeOut,
    width: 26,
    height: 26,
    decoration: BoxDecoration(
      color: on ? Palette.text : Palette.page,
      borderRadius: BorderRadius.circular(8),
      border: Border.all(color: on ? Palette.text : Palette.tertiary, width: 1.5),
    ),
    child: on ? const Icon(Icons.check_rounded, size: 18, color: Palette.page) : null,
  );
}
