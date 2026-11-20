import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:image_picker/image_picker.dart';

import '../data/api.dart';
import '../ui/pressable.dart';
import '../ui/theme.dart';
import '../ui/widgets.dart';

const _slots = {'breakfast': 'Breakfast', 'lunch': 'Lunch', 'dinner': 'Dinner', 'snack': 'Snack'};

/// The slot that fits the time of day.
String _slotNow() {
  final h = DateTime.now().hour;
  return h < 11 ? 'breakfast' : (h < 16 ? 'lunch' : (h < 22 ? 'dinner' : 'snack'));
}

/// Meals: what was eaten on a day against the calorie target. Snap meal sends the photo to Gemma for an
/// estimate you can correct before saving; Type it logs a meal by hand.
class MealsScreen extends StatefulWidget {
  const MealsScreen({super.key});
  @override
  State<MealsScreen> createState() => MealsScreenState();
}

class MealsScreenState extends State<MealsScreen> {
  DateTime _day = DateTime.now();
  Map<String, dynamic>? _m;
  String? _error;
  bool _snapping = false;
  final _picker = ImagePicker();

  bool get _isToday => isoDay(_day) == isoDay(DateTime.now());

  @override
  void initState() {
    super.initState();
    load();
  }

  int _request = 0; // only the newest day may update the page

  Future<void> load() async {
    final mine = ++_request;
    try {
      final m = await Api.instance.get('/v1/meals', {'date': isoDay(_day)}) as Map<String, dynamic>;
      if (mounted && mine == _request) setState(() => (_m = m, _error = null));
    } catch (e) {
      if (mounted && mine == _request) setState(() => _error = e is ApiException ? e.message : 'Couldn\'t load. Pull to retry.');
    }
  }

  void _shiftDay(int d) {
    final next = _day.add(Duration(days: d));
    if (next.isAfter(DateTime.now())) return;
    setState(() => (_day = next, _m = null));
    load();
  }

  @override
  Widget build(BuildContext context) {
    final m = _m;
    final meals = (m?['meals'] as List? ?? []).cast<Map<String, dynamic>>();
    final total = (m?['total_kcal'] as num?) ?? 0;
    final target = m?['target_kcal'] as num?;
    final missing = ((m?['calories'] as Map?)?['missing'] as List? ?? []).cast<String>();

    return PageList(
      onRefresh: load,
      children: [
        Wrap(
          alignment: WrapAlignment.spaceBetween,
          crossAxisAlignment: WrapCrossAlignment.center,
          spacing: 8,
          runSpacing: 4,
          children: [
            Text('Meals', style: AppText.headline),
            Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                _dayArrow(Icons.chevron_left_rounded, 'Previous day', () => _shiftDay(-1)),
                ConstrainedBox(
                  constraints: const BoxConstraints(minWidth: 72),
                  child: Text(
                    _isToday ? 'Today' : shortDate(isoDay(_day)),
                    textAlign: TextAlign.center,
                    style: AppText.label.copyWith(color: Palette.text),
                  ),
                ),
                _dayArrow(Icons.chevron_right_rounded, 'Next day', _isToday ? null : () => _shiftDay(1)),
              ],
            ),
          ],
        ),
        const SizedBox(height: 18),
        if (_error != null)
          Padding(
            padding: const EdgeInsets.only(bottom: 12),
            child: Text(_error!, style: AppText.label),
          ),
        HeroCard(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Wrap(
                alignment: WrapAlignment.spaceBetween,
                spacing: 8,
                children: [
                  Text(_isToday ? 'Eaten today' : 'Eaten', style: AppText.cardLabel),
                  if (target != null) Text('target ${grouped(target)}', style: AppText.label.copyWith(color: Palette.text)),
                ],
              ),
              const SizedBox(height: 10),
              FittedBox(
                fit: BoxFit.scaleDown,
                alignment: Alignment.centerLeft,
                child: Text(m == null ? '—' : '${grouped(total)} kcal', style: AppText.money),
              ),
              const SizedBox(height: 16),
              if (target != null) ...[
                Bar(total / target),
                const SizedBox(height: 8),
                Text(
                  total <= target ? '${grouped(target - total)} kcal left' : '${grouped(total - target)} kcal over',
                  style: AppText.label.copyWith(color: Palette.text),
                ),
              ] else if (m != null)
                Text(
                  'No calorie target yet: add your ${missing.isEmpty ? 'details' : missing.join(', ')} on the Move tab.',
                  style: AppText.label.copyWith(color: Palette.text),
                ),
            ],
          ),
        ),
        const SizedBox(height: Space.gap),
        if (_isToday)
          // Side by side normally; stacked when the screen is narrow or the text is large.
          LayoutBuilder(
            builder: (context, c) {
              final stack = c.maxWidth / MediaQuery.textScalerOf(context).scale(1) < 300;
              final snap = PillButton('Snap meal', icon: Icons.photo_camera_outlined, busy: _snapping, onTap: _snap);
              final type = PillButton('Type it', primary: false, icon: Icons.edit_outlined, onTap: () => _mealSheet());
              return stack
                  ? Column(
                      children: [
                        snap,
                        const SizedBox(height: Space.gap),
                        type,
                      ],
                    )
                  : Row(
                      children: [
                        Expanded(child: snap),
                        const SizedBox(width: Space.gap),
                        Expanded(child: type),
                      ],
                    );
            },
          ),
        if (_snapping) ...[const SizedBox(height: 8), Text('Checking the photo. This can take up to a minute.', style: AppText.label)],
        const SizedBox(height: Space.section),
        if (m != null && meals.isEmpty) Text(_isToday ? 'Nothing logged yet today.' : 'Nothing logged that day.', style: AppText.label),
        for (final meal in meals) ...[_mealCard(meal), const SizedBox(height: 10)],
      ],
    );
  }

  Widget _dayArrow(IconData icon, String label, VoidCallback? onTap) => Pressable(
    onTap: onTap,
    semanticLabel: label,
    child: SizedBox(width: 44, height: 44, child: Icon(icon, color: onTap == null ? Palette.tertiary : Palette.text)),
  );

  Widget _mealCard(Map<String, dynamic> meal) => SurfaceCard(
    onTap: () => _deleteSheet(meal),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            Text(_slots[meal['slot']] ?? '${meal['slot']}', style: AppText.bodyStrong),
            const Spacer(),
            if (meal['time'] != null) Text(meal['time'] as String, style: AppText.label),
          ],
        ),
        const SizedBox(height: 4),
        Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Expanded(child: Text(meal['food'] as String? ?? '', style: AppText.body)),
            const SizedBox(width: 12),
            Text(grouped(meal['kcal'] as num), style: AppText.bodyStrong),
          ],
        ),
      ],
    ),
  );

  // ---------------- snap ----------------

  Future<void> _snap() async {
    final source = await showFormSheet<ImageSource>(
      context,
      title: 'Snap meal',
      builder: (ctx) => Column(
        children: [
          PillButton('Take a photo', icon: Icons.photo_camera_outlined, onTap: () => Navigator.pop(ctx, ImageSource.camera)),
          const SizedBox(height: 10),
          PillButton(
            'Choose from gallery',
            primary: false,
            icon: Icons.photo_library_outlined,
            onTap: () => Navigator.pop(ctx, ImageSource.gallery),
          ),
        ],
      ),
    );
    if (source == null) return;
    final XFile? x;
    try {
      x = await _picker.pickImage(source: source, maxWidth: 1600, maxHeight: 1600, imageQuality: 82);
    } catch (_) {
      return _toast('Couldn\'t open the ${source == ImageSource.camera ? 'camera' : 'gallery'}.');
    }
    if (x == null) return;
    final name = x.name.toLowerCase();
    final mime = name.endsWith('.png') ? 'image/png' : (name.endsWith('.webp') ? 'image/webp' : 'image/jpeg');
    final bytes = await x.readAsBytes();
    setState(() => _snapping = true);
    try {
      final r =
          await Api.instance.post('/v1/meals/photo', {
                'image': {'kind': 'image', 'mime': mime, 'data': base64Encode(bytes)},
              }, const Duration(seconds: 90))
              as Map<String, dynamic>;
      if (!mounted) return;
      setState(() => _snapping = false);
      final items = (r['items'] as List).cast<Map<String, dynamic>>();
      await _mealSheet(food: items.map((i) => i['name']).join(', '), kcal: r['total_kcal'] as num, estimate: items, photo: bytes);
    } catch (e) {
      if (!mounted) return;
      setState(() => _snapping = false);
      _toast(e is ApiException ? e.message : 'Couldn\'t check the photo. Try again or type it.');
    }
  }

  void _toast(String msg) => ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(msg), behavior: SnackBarBehavior.floating));

  /// Log a meal: empty for Type it, prefilled from the photo estimate for Snap meal. Nothing saves until "Save meal".
  Future<void> _mealSheet({String? food, num? kcal, List<Map<String, dynamic>>? estimate, Uint8List? photo}) async {
    final foodC = TextEditingController(text: food ?? '');
    final kcalC = TextEditingController(text: kcal == null ? '' : '${kcal.round()}');
    var slot = _slotNow();
    await showFormSheet<void>(
      context,
      title: estimate == null ? 'Log a meal' : 'Check the estimate',
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, set) => SaveForm(
          fields: [
            if (photo != null) ...[
              ClipRRect(
                borderRadius: BorderRadius.circular(Radii.tile),
                child: Image.memory(photo, height: 160, width: double.infinity, fit: BoxFit.cover, cacheHeight: 480),
              ),
              const SizedBox(height: 12),
            ],
            if (estimate != null) ...[
              for (final i in estimate)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 3),
                  child: Row(
                    children: [
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(i['name'] as String, style: AppText.body),
                            Text(
                              [
                                if (i['grams'] != null) '${i['grams']} g',
                                i['basis'] == 'table' ? 'from the food table' : 'estimate',
                              ].join(' · '),
                              style: AppText.label,
                            ),
                          ],
                        ),
                      ),
                      Text(grouped(i['kcal'] as num), style: AppText.bodyStrong),
                    ],
                  ),
                ),
              const SizedBox(height: 4),
              Text(
                'Grams are estimated from the photo. "From the food table" uses the FAO West Africa food table; '
                'soups, stews and swallows aren\'t in it, so those are estimates. Fix anything that\'s off.',
                style: AppText.label,
              ),
              const SizedBox(height: 12),
            ],
            Text('Meal', style: AppText.caption),
            const SizedBox(height: 6),
            ChoicePills(options: _slots, value: slot, onChanged: (v) => set(() => slot = v)),
            const SizedBox(height: 12),
            Field(label: 'Food', controller: foodC, autofocus: estimate == null, hint: 'e.g. Jollof rice and chicken'),
            const SizedBox(height: 12),
            Field(label: 'Calories (kcal)', controller: kcalC, number: true),
          ],
          action: 'Save meal',
          onSave: () async {
            final k = double.tryParse(kcalC.text);
            if (foodC.text.trim().isEmpty) return 'Say what you ate.';
            if (k == null) return 'Enter the calories.';
            final m = await Api.instance.post('/v1/meals', {'slot': slot, 'food': foodC.text.trim(), 'kcal': k}) as Map<String, dynamic>;
            if (mounted) setState(() => _m = m);
            return null;
          },
        ),
      ),
    );
  }

  Future<void> _deleteSheet(Map<String, dynamic> meal) async {
    await showFormSheet<void>(
      context,
      title: '${_slots[meal['slot']] ?? meal['slot']}: ${meal['food']}',
      builder: (ctx) => SaveForm(
        fields: [
          Text('${grouped(meal['kcal'] as num)} kcal${meal['time'] != null ? ' · logged ${meal['time']}' : ''}', style: AppText.label),
        ],
        action: 'Delete this meal',
        onSave: () async {
          HapticFeedback.mediumImpact();
          await Api.instance.delete('/v1/meals/${meal['id']}');
          await load();
          return null;
        },
      ),
    );
  }
}
