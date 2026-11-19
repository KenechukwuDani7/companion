import 'package:flutter/material.dart';

import '../assistant/controller.dart';
import '../data/api.dart';
import '../ui/pressable.dart';
import '../ui/theme.dart';
import '../ui/widgets.dart';

/// Money (sub page of Today): spending by what it was for, income by where it came from, and what
/// still needs a tag. Tap an item to tag it, or to explain or split a balance change.
class MoneyScreen extends StatefulWidget {
  const MoneyScreen({super.key});
  @override
  State<MoneyScreen> createState() => _MoneyScreenState();
}

class _MoneyScreenState extends State<MoneyScreen> {
  String _range = 'today';
  Map<String, dynamic>? _s;
  String? _error;
  bool _loading = true;
  int _request = 0; // only the newest range may update the page
  String? _openCategory; // receipts shown for this spending category or income source

  @override
  void initState() {
    super.initState();
    AssistantController.instance.setPage('Money');
    _load();
  }

  @override
  void dispose() {
    AssistantController.instance.setPage('Today');
    super.dispose();
  }

  Future<void> _load() async {
    final now = DateTime.now();
    String iso(DateTime d) => '${d.year}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';
    final q = switch (_range) {
      'week' => {'from': iso(now.subtract(Duration(days: now.weekday - 1))), 'to': iso(now)},
      'month' => {'from': iso(DateTime(now.year, now.month, 1)), 'to': iso(now)},
      _ => {'from': 'today'},
    };
    final mine = ++_request;
    if (mounted) setState(() => _loading = true);
    try {
      final s = await Api.instance.get('/v1/finance/summary', q) as Map<String, dynamic>;
      if (!mounted || mine != _request) return;
      setState(() => (_s = s, _error = null, _loading = false));
    } catch (e) {
      if (!mounted || mine != _request) return;
      setState(() => (_error = e is ApiException ? e.message : 'Couldn\'t load.', _loading = false));
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = _s;
    final spending = (s?['spending_by_category'] as List?) ?? [];
    final income = (s?['income_by_source'] as List?) ?? [];
    final untagged = (s?['uncategorized'] as List?) ?? [];
    final excluded = (s?['excluded'] as List?) ?? [];
    final txs = ((s?['transactions'] as List?) ?? []).cast<Map<String, dynamic>>();
    final inferred = txs.where((t) => t['source'] == 'opay_balance' && t['category'] == null).length;
    final synced = s?['opay_last_synced'] as String?;
    return Scaffold(
      body: RefreshIndicator(
        color: Palette.text,
        onRefresh: _load,
        child: ListView(
          padding: EdgeInsets.fromLTRB(Space.page, MediaQuery.of(context).padding.top + 8, Space.page, 140),
          children: [
            Row(
              children: [
                RoundIconButton(icon: Icons.chevron_left_rounded, label: 'Back', onTap: () => Navigator.pop(context)),
                const Spacer(),
                Text('Money', style: AppText.title),
                const Spacer(),
                const SizedBox(width: 44),
              ],
            ),
            const SizedBox(height: Space.section),
            _segmented(),
            const SizedBox(height: 16),
            if (_error != null) Text(_error!, style: AppText.label),
            AnimatedOpacity(
              // The previous range fades while the new one loads, so old totals aren't read as new.
              opacity: _loading ? 0.35 : 1,
              duration: const Duration(milliseconds: 150),
              child: Container(
                padding: const EdgeInsets.all(20),
                decoration: BoxDecoration(color: Palette.accent, borderRadius: BorderRadius.circular(Radii.hero)),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    _figure('Spent', _loading && s == null ? '—' : s?['spent'] ?? '—', big: true),
                    const SizedBox(height: 16),
                    _figure('Received', _loading && s == null ? '—' : s?['received'] ?? '—', big: false, alignStart: true),
                    const SizedBox(height: 12),
                    Text(
                      [
                        synced == null ? 'OPay not synced yet' : 'OPay checked ${_ago(synced)}',
                        if (inferred > 0) 'includes $inferred unexplained balance change${inferred == 1 ? '' : 's'} (net amounts)',
                      ].join(' · '),
                      style: AppText.label.copyWith(color: Palette.text),
                    ),
                  ],
                ),
              ),
            ),
            const SizedBox(height: Space.section),
            if (untagged.isNotEmpty) ...[
              Text('To tag or explain', style: AppText.title),
              const SizedBox(height: 4),
              Text('Tap one to say what it was, or ask Ichaka.', style: AppText.label),
              const SizedBox(height: 8),
              for (final u in untagged)
                Pressable(
                  onTap: () => _resolveSheet(u as Map<String, dynamic>),
                  child: _row(
                    u['balance_change'] == true ? 'Balance change (no email)' : u['counterparty'],
                    u['window'] ?? '${u['date']} ${u['time'] ?? ''}',
                    '${u['direction'] == 'in' ? '+' : '−'}${u['amount']}',
                  ),
                ),
              const SizedBox(height: Space.section),
            ],
            Text('Spending', style: AppText.title),
            const SizedBox(height: 4),
            if (spending.isEmpty) Text('Nothing yet.', style: AppText.label),
            for (final c in spending) ...[
              Pressable(
                onTap: () => setState(() => _openCategory = _openCategory == 'out:${c['category']}' ? null : 'out:${c['category']}'),
                semanticLabel: '${_label(c['category'])}, ${c['total']}. Show receipts',
                child: _row(_label(c['category']), '${c['count']} payment${c['count'] == 1 ? '' : 's'} · tap for receipts', c['total']),
              ),
              if (_openCategory == 'out:${c['category']}')
                ..._receipts(txs.where((t) => t['direction'] == 'out' && (t['category'] ?? 'uncategorized') == c['category'])),
            ],
            const SizedBox(height: Space.section),
            Text('Income', style: AppText.title),
            const SizedBox(height: 4),
            if (income.isEmpty) Text('Nothing yet.', style: AppText.label),
            for (final c in income) ...[
              Pressable(
                onTap: () => setState(() => _openCategory = _openCategory == 'in:${c['source']}' ? null : 'in:${c['source']}'),
                semanticLabel: '${c['source']}, ${c['total']}. Show receipts',
                child: _row(c['source'], '${_label(c['category'])} · tap for receipts', c['total']),
              ),
              if (_openCategory == 'in:${c['source']}')
                ..._receipts(txs.where((t) => t['direction'] == 'in' && t['counterparty'] == c['source'])),
            ],
            if (excluded.isNotEmpty) ...[
              const SizedBox(height: Space.section),
              Text('Left out of totals', style: AppText.title),
              const SizedBox(height: 4),
              for (final e in excluded)
                _row(e['counterparty'], '${e['reason']} · ${e['date']}', '${e['direction'] == 'in' ? '+' : '−'}${e['amount']}'),
            ],
          ],
        ),
      ),
    );
  }

  /// The receipts behind one total, indented under it.
  List<Widget> _receipts(Iterable<Map<String, dynamic>> rows) => [
    for (final t in rows)
      Padding(
        padding: const EdgeInsets.only(left: 16),
        child: _row(
          t['source'] == 'opay_balance' ? '${t['counterparty']} (balance change)' : t['counterparty'] as String?,
          '${t['date']}${t['time'] != null ? ' ${t['time']}' : ''}${t['source'] == 'manual' ? ' · logged by hand' : ''}',
          '${t['direction'] == 'in' ? '+' : '−'}${t['amount']}',
        ),
      ),
    if (rows.isEmpty)
      Padding(
        padding: const EdgeInsets.only(left: 16, bottom: 8),
        child: Text('Receipts not listed for this range.', style: AppText.label),
      ),
  ];

  String _ago(String iso) {
    final t = DateTime.tryParse(iso);
    if (t == null) return iso;
    final m = DateTime.now().difference(t).inMinutes;
    return m < 1
        ? 'just now'
        : m < 60
        ? '$m min ago'
        : m < 1440
        ? '${m ~/ 60} h ago'
        : '${m ~/ 1440} d ago';
  }

  static const _spend = ['food', 'transport', 'data_airtime', 'bills', 'shopping', 'family', 'transfer_to_person', 'other'];
  static const _income = ['salary', 'client_business', 'transfer_from_person', 'refund', 'interest', 'other'];

  /// Tag a record, or explain a balance change (one label, or split into parts that add up to it).
  Future<void> _resolveSheet(Map<String, dynamic> u) async {
    final isGap = u['balance_change'] == true;
    final changeKobo = (u['amount_kobo'] as num).toInt() * (u['direction'] == 'in' ? 1 : -1);
    if (!isGap) {
      final cats = u['direction'] == 'in' ? _income : _spend;
      await showFormSheet<void>(
        context,
        title: '${u['direction'] == 'in' ? '+' : '−'}${u['amount']} · ${u['counterparty']}',
        builder: (ctx) => Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(u['direction'] == 'in' ? 'Where did it come from?' : 'What was it for?', style: AppText.label),
            const SizedBox(height: 10),
            ChoicePills<String>(
              options: {for (final c in cats) c: _label(c)},
              value: '',
              onChanged: (c) async {
                Navigator.pop(ctx);
                try {
                  await Api.instance.post('/v1/finance/transactions/${u['id']}/category', {'category': c});
                } catch (e) {
                  if (mounted) setState(() => _error = e is ApiException ? e.message : 'Couldn\'t save.');
                }
                _load();
              },
            ),
          ],
        ),
      );
      return;
    }
    // Balance change: parts must add up to the change (up to ₦50 left over is filed automatically).
    final parts = <_Part>[
      _Part(changeKobo >= 0 ? 'in' : 'out', (changeKobo.abs() / 100).toStringAsFixed(2).replaceAll(RegExp(r'\.00$'), '')),
    ];
    await showFormSheet<void>(
      context,
      title: 'Explain ${changeKobo >= 0 ? '+' : '−'}${u['amount']}',
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, set) {
          final sum = parts.fold<int>(0, (a, p) => a + p.signedKobo);
          final left = changeKobo - sum;
          return SaveForm(
            fields: [
              Text(
                '${u['window'] ?? u['date']}. OPay doesn\'t email money received, USSD or airtime, so say what it was. '
                'Split it if it was a mix, e.g. 27k from a client and 2k airtime.',
                style: AppText.label,
              ),
              for (final (i, p) in parts.indexed) ...[
                const SizedBox(height: 14),
                Row(
                  children: [
                    Text('Part ${i + 1}', style: AppText.caption),
                    const Spacer(),
                    if (parts.length > 1)
                      Pressable(
                        onTap: () => set(() => parts.removeAt(i)),
                        child: Text('Remove', style: AppText.label),
                      ),
                  ],
                ),
                const SizedBox(height: 6),
                ChoicePills<String>(
                  options: const {'in': 'Money in', 'out': 'Money out'},
                  value: p.direction,
                  onChanged: (v) => set(() => (p.direction = v, p.category = null)),
                ),
                const SizedBox(height: 8),
                Row(
                  children: [
                    Expanded(
                      child: Field(label: 'Amount (₦)', controller: p.amount, number: true),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      flex: 2,
                      child: Field(
                        label: p.direction == 'in' ? 'From' : 'On / to',
                        controller: p.who,
                        hint: p.direction == 'in' ? 'e.g. Acme' : 'e.g. airtime',
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 8),
                ChoicePills<String>(
                  options: {for (final c in p.direction == 'in' ? _income : _spend) c: _label(c)},
                  value: p.category ?? '',
                  onChanged: (v) => set(() => p.category = v),
                ),
              ],
              const SizedBox(height: 12),
              Row(
                children: [
                  Pressable(
                    onTap: () => set(() => parts.add(_Part(left >= 0 ? 'in' : 'out', ''))),
                    child: Text('+ Add a part', style: AppText.bodyStrong),
                  ),
                  const Spacer(),
                  // Recomputed as amounts are typed.
                  ListenableBuilder(
                    listenable: Listenable.merge([for (final p in parts) p.amount]),
                    builder: (_, _) {
                      final l = changeKobo - parts.fold<int>(0, (a, p) => a + p.signedKobo);
                      return Text(
                        l.abs() <= 5000 ? 'Adds up' : '${l > 0 ? '+' : '−'}₦${(l.abs() / 100).toStringAsFixed(2)} left',
                        style: AppText.label,
                      );
                    },
                  ),
                ],
              ),
            ],
            action: 'Save explanation',
            onSave: () async {
              for (final p in parts) {
                if (p.kobo <= 0) return 'Enter an amount for every part.';
                if (p.who.text.trim().isEmpty) return 'Say who or what each part was.';
                if (p.category == null) return 'Pick a category for every part.';
              }
              await Api.instance.post('/v1/finance/transactions/${u['id']}/explain', {
                'parts': [
                  for (final p in parts)
                    {'direction': p.direction, 'amount_naira': p.kobo / 100, 'counterparty': p.who.text.trim(), 'category': p.category},
                ],
              });
              _load();
              return null;
            },
          );
        },
      ),
    );
  }

  String _label(String? c) => (c ?? 'uncategorized').replaceAll('_', ' ').replaceFirstMapped(RegExp(r'^.'), (m) => m[0]!.toUpperCase());

  Widget _segmented() => Container(
    padding: const EdgeInsets.all(4),
    decoration: BoxDecoration(color: Palette.surface, borderRadius: BorderRadius.circular(Radii.pill)),
    child: Row(
      children: [
        for (final r in const ['today', 'week', 'month'])
          Expanded(
            child: Pressable(
              onTap: () {
                if (_range == r) return;
                setState(() => _range = r);
                _load();
              },
              child: Container(
                padding: const EdgeInsets.symmetric(vertical: 10),
                alignment: Alignment.center,
                decoration: BoxDecoration(
                  color: _range == r ? Palette.text : Colors.transparent,
                  borderRadius: BorderRadius.circular(Radii.pill),
                ),
                child: Text(
                  r[0].toUpperCase() + r.substring(1),
                  style: AppText.label.copyWith(color: _range == r ? Palette.page : Palette.text),
                ),
              ),
            ),
          ),
      ],
    ),
  );

  Widget _figure(String label, String value, {bool big = false, bool alignStart = false}) => Column(
    crossAxisAlignment: big || alignStart ? CrossAxisAlignment.start : CrossAxisAlignment.end,
    children: [
      Text(label, style: AppText.cardLabel),
      const SizedBox(height: 4),
      FittedBox(
        fit: BoxFit.scaleDown,
        child: Text(value, style: big ? AppText.money : AppText.moneySecondary),
      ),
    ],
  );

  Widget _row(String? title, String sub, String amount) => Padding(
    padding: const EdgeInsets.symmetric(vertical: 9),
    child: Row(
      children: [
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(title ?? '', style: AppText.bodyStrong, maxLines: 1, overflow: TextOverflow.ellipsis),
              Text(sub, style: AppText.label, maxLines: 1, overflow: TextOverflow.ellipsis),
            ],
          ),
        ),
        const SizedBox(width: 12),
        Text(amount, style: AppText.bodyStrong),
      ],
    ),
  );
}

/// One part of a balance-change explanation.
class _Part {
  _Part(this.direction, String amount) : amount = TextEditingController(text: amount);
  String direction;
  final TextEditingController amount;
  final who = TextEditingController();
  String? category;

  int get kobo => ((double.tryParse(amount.text.replaceAll(',', '')) ?? 0) * 100).round();
  int get signedKobo => direction == 'in' ? kobo : -kobo;
}
