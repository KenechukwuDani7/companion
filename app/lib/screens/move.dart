import 'dart:math' as math;

import 'package:flutter/material.dart';

import '../data/api.dart';
import '../data/device.dart';
import '../ui/theme.dart';
import '../ui/widgets.dart';

/// Move: weight (latest weigh-in, trend, pace), the weekly weigh-in, the target, and the calorie target
/// worked out on the server from height, age, sex and activity.
class MoveScreen extends StatefulWidget {
  const MoveScreen({super.key});
  @override
  State<MoveScreen> createState() => MoveScreenState();
}

class MoveScreenState extends State<MoveScreen> {
  Map<String, dynamic>? _w;
  String? _error;

  @override
  void initState() {
    super.initState();
    load();
  }

  Map<String, int>? _steps; // per day, from the phone's step counter
  bool _stepsChecked = false;
  Map<String, dynamic>? _screen;
  bool _usageAccess = false;

  Future<void> load() async {
    // Phone data first (no network), then the server.
    Device.instance.syncSteps().then((s) => mounted ? setState(() => (_steps = s, _stepsChecked = true)) : null);
    Device.instance.hasUsageAccess().then((ok) async {
      final st = ok ? await Device.instance.screenTimeToday() : null;
      if (mounted) setState(() => (_usageAccess = ok, _screen = st));
    });
    try {
      final w = await Api.instance.get('/v1/weight') as Map<String, dynamic>;
      if (mounted) setState(() => (_w = w, _error = null));
    } catch (e) {
      if (mounted) setState(() => _error = e is ApiException ? e.message : 'Couldn\'t load. Pull to retry.');
    }
  }

  Widget _stepsCard() {
    final s = _steps;
    if (s == null) {
      return SurfaceCard(
        onTap: _stepsChecked ? () => Device.instance.askActivityPermission().then((_) => load()) : null,
        child: Text(
          _stepsChecked ? 'Steps need the "Physical activity" permission. Tap to allow.' : 'Reading steps…',
          style: AppText.body.copyWith(color: Palette.secondary),
        ),
      );
    }
    final now = DateTime.now();
    final monday = DateTime(now.year, now.month, now.day).subtract(Duration(days: now.weekday - 1));
    final week = [for (var i = 0; i < 7; i++) isoDay(monday.add(Duration(days: i)))];
    final today = s[isoDay(now)] ?? 0;
    final maxDay = week.map((d) => s[d] ?? 0).fold<int>(1, math.max);
    const goal = 10000;
    return HeroCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Text('Steps today', style: AppText.cardLabel),
              const Spacer(),
              Text('goal ${grouped(goal)}', style: AppText.label.copyWith(color: Palette.text)),
            ],
          ),
          const SizedBox(height: 10),
          Text(grouped(today), style: AppText.money),
          const SizedBox(height: 12),
          Bar(today / goal),
          const SizedBox(height: 16),
          SizedBox(
            height: 70,
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.end,
              children: [
                for (final d in week)
                  Expanded(
                    child: Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 3),
                      child: Column(
                        mainAxisAlignment: MainAxisAlignment.end,
                        children: [
                          Container(
                            height: math.max(3, 48 * (s[d] ?? 0) / maxDay),
                            decoration: BoxDecoration(
                              color: d == isoDay(now) ? Palette.text : Palette.text.withValues(alpha: 0.35),
                              borderRadius: BorderRadius.circular(4),
                            ),
                          ),
                          const SizedBox(height: 4),
                          Text(shortDate(d)[0], style: AppText.caption.copyWith(color: Palette.text)),
                        ],
                      ),
                    ),
                  ),
              ],
            ),
          ),
          Text(
            'Counted by the phone in your pocket; it starts from when the app first ran.',
            style: AppText.label.copyWith(color: Palette.text),
          ),
        ],
      ),
    );
  }

  Widget _screenCard() {
    final st = _screen;
    if (!_usageAccess || st == null) {
      return SurfaceCard(
        onTap: Device.instance.openUsageAccessSettings,
        child: Row(
          children: [
            Expanded(
              child: Text(
                'Screen time needs "Usage access". Tap, find Companion, and turn it on.',
                style: AppText.body.copyWith(color: Palette.secondary),
              ),
            ),
            const Icon(Icons.chevron_right_rounded, color: Palette.secondary),
          ],
        ),
      );
    }
    String hm(int m) => m >= 60 ? '${m ~/ 60}h ${m % 60}m' : '${m}m';
    final top = ((st['top'] as List?) ?? []).cast<Map>();
    return SurfaceCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Text('Screen time today', style: AppText.cardLabel),
              const Spacer(),
              Text(hm((st['total_minutes'] as num).toInt()), style: AppText.number),
            ],
          ),
          const SizedBox(height: 10),
          for (final a in top.take(5))
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 3),
              child: Row(
                children: [
                  Expanded(child: Text('${a['app']}', style: AppText.body)),
                  Text(hm((a['minutes'] as num).toInt()), style: AppText.label),
                ],
              ),
            ),
        ],
      ),
    );
  }

  Future<void> _post(String path, Map<String, dynamic> body) async {
    final w = await Api.instance.post(path, body) as Map<String, dynamic>;
    if (mounted) setState(() => _w = w);
  }

  @override
  Widget build(BuildContext context) {
    final w = _w;
    final weighins = (w?['weighins'] as List? ?? []).cast<Map<String, dynamic>>();
    final latest = w?['latest'] as Map<String, dynamic>?;
    final goal = w?['goal'] as Map<String, dynamic>?;
    final progress = w?['progress'] as Map<String, dynamic>? ?? {};
    final cal = w?['calories'] as Map<String, dynamic>? ?? {};
    final target = (goal?['target_kg'] as num?)?.toDouble();
    final change = (w?['change_from_previous_kg'] as num?)?.toDouble();
    final pace = (progress['actual_pace_kg_per_week'] as num?)?.toDouble();

    return PageList(
      onRefresh: load,
      children: [
        const PageTitle('Move'),
        const SizedBox(height: 18),
        if (_error != null)
          Padding(
            padding: const EdgeInsets.only(bottom: 12),
            child: Text(_error!, style: AppText.label),
          ),
        if (w == null && _error == null)
          const SizedBox(
            height: 200,
            child: Center(child: CircularProgressIndicator(strokeWidth: 2, color: Palette.text)),
          ),
        _stepsCard(),
        const SizedBox(height: Space.gap),
        if (w != null) ...[
          _weightHero(latest, target, weighins, progress),
          if (weighins.length >= 2) ...[
            const SizedBox(height: Space.gap),
            SurfaceCard(
              padding: const EdgeInsets.fromLTRB(16, 16, 16, 12),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text('Weekly trend', style: AppText.cardLabel),
                  const SizedBox(height: 12),
                  SizedBox(
                    height: 150,
                    child: _TrendChart(weighins: weighins, target: target),
                  ),
                ],
              ),
            ),
            const SizedBox(height: Space.gap),
            Row(
              children: [
                Expanded(
                  child: SurfaceCard(
                    child: Stat('Since last weigh-in', change == null ? '—' : '${change > 0 ? '+' : ''}${change.toStringAsFixed(1)} kg'),
                  ),
                ),
                const SizedBox(width: Space.gap),
                Expanded(
                  child: SurfaceCard(
                    child: Stat('Average pace', pace == null ? '—' : '${pace > 0 ? '-' : '+'}${pace.abs().toStringAsFixed(2)} kg/wk'),
                  ),
                ),
              ],
            ),
          ],
          if ((progress['verdict'] as String?)?.isNotEmpty == true && latest != null) ...[
            const SizedBox(height: 14),
            Text(progress['verdict'] as String, style: AppText.body.copyWith(color: Palette.secondary)),
          ],
          const SizedBox(height: Space.section),
          PillButton(
            latest == null ? 'Log your first weigh-in' : 'Log this week',
            icon: Icons.monitor_weight_outlined,
            onTap: () => _weighInSheet(latest, target),
          ),
          const SizedBox(height: 10),
          PillButton(target == null ? 'Set a target' : 'Edit target', primary: false, onTap: () => _targetSheet(goal)),
          const SizedBox(height: Space.section),
          _calorieCard(cal),
          const SizedBox(height: Space.section),
          _screenCard(),
        ],
      ],
    );
  }

  Widget _weightHero(Map<String, dynamic>? latest, double? target, List<Map<String, dynamic>> weighins, Map<String, dynamic> progress) {
    if (latest == null) {
      return HeroCard(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text('Weight', style: AppText.cardLabel),
            const SizedBox(height: 10),
            Text('No weigh-ins yet.', style: AppText.moneySecondary),
            const SizedBox(height: 10),
            Text('Weigh in once a week, same morning, before eating.', style: AppText.label.copyWith(color: Palette.text)),
          ],
        ),
      );
    }
    final kg = (latest['kg'] as num).toDouble();
    final start = (weighins.first['kg'] as num).toDouble();
    final toGo = target == null ? null : math.max(0.0, kg - target);
    final fraction = target == null || start <= target ? 0.0 : ((start - kg) / (start - target)).clamp(0.0, 1.0);
    return HeroCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Text('Latest weigh-in', style: AppText.cardLabel),
              const Spacer(),
              Text(shortDate(latest['date'] as String), style: AppText.label.copyWith(color: Palette.text)),
            ],
          ),
          const SizedBox(height: 10),
          Text('${kg.toStringAsFixed(1)} kg', style: AppText.money),
          const SizedBox(height: 16),
          if (target != null) ...[
            Row(
              children: [
                Text('Target ${target.toStringAsFixed(1)} kg', style: AppText.label.copyWith(color: Palette.text)),
                const Spacer(),
                Text(toGo == 0 ? 'Reached' : '${toGo!.toStringAsFixed(1)} kg to go', style: AppText.label.copyWith(color: Palette.text)),
              ],
            ),
            const SizedBox(height: 8),
            Bar(fraction),
            const SizedBox(height: 10),
            Text(_targetLine(), style: AppText.label.copyWith(color: Palette.text)),
            if (_w?['goal']?['target_warning'] != null) ...[
              const SizedBox(height: 6),
              Text(_w!['goal']['target_warning'] as String, style: AppText.label.copyWith(color: const Color(0xFFB4233C))),
            ],
          ] else
            Text('No target set yet.', style: AppText.label.copyWith(color: Palette.text)),
        ],
      ),
    );
  }

  Widget _calorieCard(Map<String, dynamic> cal) {
    final missing = (cal['missing'] as List? ?? []).cast<String>();
    final bmi = cal['bmi'] as num?;
    return SurfaceCard(
      onTap: _profileSheet,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Text('Daily calorie target', style: AppText.cardLabel),
              const Spacer(),
              const Icon(Icons.chevron_right_rounded, size: 20, color: Palette.secondary),
            ],
          ),
          const SizedBox(height: 8),
          if (missing.isNotEmpty)
            Text('Add your ${missing.join(', ')} to work it out.', style: AppText.body.copyWith(color: Palette.secondary))
          else ...[
            Text('${grouped(cal['target'] as num)} kcal', style: AppText.number),
            const SizedBox(height: 10),
            _calRow('Resting burn', grouped(cal['resting'] as num)),
            _calRow('With activity', grouped(cal['with_activity'] as num)),
            _calRow('For ${(cal['pace_kg_per_week'] as num).toStringAsFixed(2)} kg a week', grouped(cal['daily_change'] as num)),
            if (cal['floor_applied'] == true)
              Text('Raised to the ${grouped(cal['floor'] as num)} kcal safety floor.', style: AppText.label),
          ],
          if (bmi != null) ...[const SizedBox(height: 6), Text('BMI ${bmi.toStringAsFixed(1)}', style: AppText.label)],
        ],
      ),
    );
  }

  Widget _calRow(String l, String v) => Padding(
    padding: const EdgeInsets.symmetric(vertical: 3),
    child: Row(
      children: [
        Text(l, style: AppText.body),
        const Spacer(),
        Text(v, style: AppText.bodyStrong),
      ],
    ),
  );

  // ---------------- sheets ----------------

  Future<void> _weighInSheet(Map<String, dynamic>? latest, double? target) async {
    final kg = TextEditingController();
    final note = TextEditingController();
    await showFormSheet<void>(
      context,
      title: 'Weigh-in, ${shortDate(isoDay(DateTime.now()))}',
      builder: (ctx) => SaveForm(
        fields: [
          if (latest != null)
            Text(
              'Last time: ${(latest['kg'] as num).toStringAsFixed(1)} kg on ${shortDate(latest['date'] as String)}',
              style: AppText.label,
            ),
          if (latest != null) const SizedBox(height: 12),
          Field(label: 'This week (kg)', controller: kg, number: true, autofocus: true, hint: 'e.g. 78.0'),
          const SizedBox(height: 12),
          Field(label: 'Note (optional)', controller: note, hint: 'Anything that affected it?'),
        ],
        action: 'Save weigh-in',
        onSave: () async {
          final v = double.tryParse(kg.text.replaceAll(',', '.'));
          if (v == null) return 'Enter your weight in kg.';
          await _post('/v1/weighins', {'kg': v, if (note.text.trim().isNotEmpty) 'note': note.text.trim()});
          return null;
        },
      ),
    );
  }

  /// "By 28 Feb: 0.42 kg a week needed · BMI 23.7 at target" or "At 0.5 kg a week: about 12 Jan".
  String _targetLine() {
    final g = (_w?['goal'] as Map<String, dynamic>?) ?? {};
    final parts = <String>[
      if (g['target_date'] != null && g['pace_needed_for_date'] != null)
        'By ${shortDate(g['target_date'] as String)}: ${(g['pace_needed_for_date'] as num).toStringAsFixed(2)} kg a week needed',
      if (g['date_at_planned_pace'] != null)
        'At ${g['pace_kg_per_week']} kg a week: about ${shortDate(g['date_at_planned_pace'] as String)}',
      if (g['bmi_at_target'] != null) 'BMI ${(g['bmi_at_target'] as num).toStringAsFixed(1)} at target',
    ];
    return parts.join(' · ');
  }

  Future<void> _targetSheet(Map<String, dynamic>? goal) async {
    final kg = TextEditingController(text: (goal?['target_kg'] as num?)?.toString() ?? '');
    String? date = goal?['target_date'] as String?;
    final pace = TextEditingController(text: (goal?['pace_kg_per_week'] as num?)?.toString() ?? '0.5');
    // By pace or by date, not both; the app works out the other.
    var byPace = goal?['pace_kg_per_week'] != null && goal?['target_date'] == null;
    await showFormSheet<void>(
      context,
      title: 'Weight target',
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, set) => SaveForm(
          fields: [
            Field(label: 'Target weight (kg)', controller: kg, number: true, autofocus: true),
            const SizedBox(height: 12),
            ChoicePills<bool>(options: const {false: 'By date', true: 'By pace'}, value: byPace, onChanged: (v) => set(() => byPace = v)),
            const SizedBox(height: 12),
            if (byPace) ...[
              Field(label: 'Kg a week', controller: pace, number: true, hint: '0.25 to 1'),
              const SizedBox(height: 6),
              Text('The app works out when you\'ll get there.', style: AppText.label),
            ] else ...[
              Text('Target date', style: AppText.caption),
              const SizedBox(height: 6),
              SurfaceCard(
                onTap: () async {
                  final now = DateTime.now();
                  final d = await showDatePicker(
                    context: ctx,
                    firstDate: now,
                    lastDate: DateTime(now.year + 3),
                    initialDate: DateTime.tryParse(date ?? '') ?? now.add(const Duration(days: 90)),
                  );
                  if (d != null) set(() => date = isoDay(d));
                },
                child: Text(date == null ? 'Pick a date' : shortDate(date!), style: AppText.body),
              ),
              const SizedBox(height: 6),
              Text('The app works out the pace you need.', style: AppText.label),
            ],
          ],
          action: 'Save target',
          onSave: () async {
            final v = double.tryParse(kg.text.replaceAll(',', '.'));
            if (v == null) return 'Enter a target in kg.';
            if (byPace) {
              final p = double.tryParse(pace.text.replaceAll(',', '.'));
              if (p == null || p < 0.1 || p > 1) return 'Pace must be between 0.1 and 1 kg a week.';
              await _post('/v1/weight/target', {'target_kg': v, 'pace_kg_per_week': p});
            } else {
              if (date == null) return 'Pick a target date.';
              await _post('/v1/weight/target', {'target_kg': v, 'target_date': date});
            }
            return null;
          },
        ),
      ),
    );
  }

  Future<void> _profileSheet() async {
    final p = (_w?['profile'] as Map<String, dynamic>?) ?? {};
    final labels = (_w?['activity_labels'] as Map<String, dynamic>?)?.cast<String, String>() ?? {};
    final height = TextEditingController(text: (p['heightCm'] as num?)?.toString() ?? '');
    String? dob = p['dateOfBirth'] as String?;
    String sex = p['sex'] as String? ?? 'male';
    String activity = p['activityLevel'] as String? ?? 'light';
    await showFormSheet<void>(
      context,
      title: 'Your details',
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, set) => SaveForm(
          fields: [
            Text('Used for the calorie target and BMI.', style: AppText.label),
            const SizedBox(height: 12),
            Field(label: 'Height (cm)', controller: height, number: true),
            const SizedBox(height: 12),
            Text('Date of birth', style: AppText.caption),
            const SizedBox(height: 6),
            SurfaceCard(
              onTap: () async {
                final d = await showDatePicker(
                  context: ctx,
                  firstDate: DateTime(1940),
                  lastDate: DateTime.now(),
                  initialDate: DateTime.tryParse(dob ?? '') ?? DateTime(1997),
                  initialDatePickerMode: DatePickerMode.year,
                );
                if (d != null) set(() => dob = isoDay(d));
              },
              child: Text(dob == null ? 'Pick a date' : shortDate(dob!), style: AppText.body),
            ),
            const SizedBox(height: 12),
            Text('Sex', style: AppText.caption),
            const SizedBox(height: 6),
            ChoicePills(options: const {'male': 'Male', 'female': 'Female'}, value: sex, onChanged: (v) => set(() => sex = v)),
            const SizedBox(height: 12),
            Text('Activity', style: AppText.caption),
            const SizedBox(height: 6),
            ChoicePills(
              options: labels.isEmpty ? {activity: activity} : labels,
              value: activity,
              onChanged: (v) => set(() => activity = v),
            ),
          ],
          action: 'Save details',
          onSave: () async {
            final h = double.tryParse(height.text);
            if (h == null) return 'Enter your height in cm.';
            await _post('/v1/profile', {'height_cm': h, 'date_of_birth': ?dob, 'sex': sex, 'activity_level': activity});
            return null;
          },
        ),
      ),
    );
  }
}

/// Line through the weigh-ins with a dashed target line. No animation: it's data.
class _TrendChart extends StatelessWidget {
  const _TrendChart({required this.weighins, this.target});
  final List<Map<String, dynamic>> weighins;
  final double? target;
  @override
  Widget build(BuildContext context) =>
      CustomPaint(painter: _TrendPainter(weighins.map((w) => (w['kg'] as num).toDouble()).toList(), target), size: Size.infinite);
}

class _TrendPainter extends CustomPainter {
  _TrendPainter(this.kgs, this.target);
  final List<double> kgs;
  final double? target;

  @override
  void paint(Canvas canvas, Size size) {
    final all = [...kgs, ?target];
    var lo = all.reduce(math.min), hi = all.reduce(math.max);
    if (hi - lo < 1) (lo, hi) = (lo - 0.5, hi + 0.5);
    final pad = (hi - lo) * 0.12;
    lo -= pad;
    hi += pad;
    const left = 4.0, right = 4.0, top = 8.0, bottom = 8.0;
    double y(double kg) => top + (hi - kg) / (hi - lo) * (size.height - top - bottom);
    double x(int i) => kgs.length == 1 ? size.width / 2 : left + i * (size.width - left - right) / (kgs.length - 1);

    if (target != null) {
      final ty = y(target!);
      final dash = Paint()
        ..color = Palette.secondary
        ..strokeWidth = 1.2;
      for (var dx = 0.0; dx < size.width; dx += 10) {
        canvas.drawLine(Offset(dx, ty), Offset(math.min(dx + 5, size.width), ty), dash);
      }
      final tp = TextPainter(
        text: TextSpan(text: 'Target ${target!.toStringAsFixed(1)}', style: AppText.caption),
        textDirection: TextDirection.ltr,
      )..layout();
      tp.paint(canvas, Offset(0, ty < 20 ? ty + 4 : ty - tp.height - 4));
    }
    final line = Paint()
      ..color = Palette.text
      ..strokeWidth = 2.5
      ..style = PaintingStyle.stroke
      ..strokeCap = StrokeCap.round
      ..strokeJoin = StrokeJoin.round;
    final path = Path()..moveTo(x(0), y(kgs[0]));
    for (var i = 1; i < kgs.length; i++) {
      path.lineTo(x(i), y(kgs[i]));
    }
    canvas.drawPath(path, line);
    final dot = Paint()..color = Palette.text;
    for (var i = 0; i < kgs.length; i++) {
      canvas.drawCircle(Offset(x(i), y(kgs[i])), i == kgs.length - 1 ? 5 : 3.5, dot);
    }
  }

  @override
  bool shouldRepaint(_TrendPainter old) => old.kgs.join() != kgs.join() || old.target != target;
}
