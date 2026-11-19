import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'api.dart';

/// Native phone features (MainActivity.kt): step counter, screen time, the bubble over other apps.
class Device {
  Device._();
  static final instance = Device._();
  static const _ch = MethodChannel('companion/device');
  static const _sentKey = 'steps.sent';

  /// Called with "talk" when the bubble over other apps is tapped.
  void Function(String action)? onLaunchAction;

  void listen() {
    _ch.setMethodCallHandler((call) async {
      if (call.method == 'launchAction' && call.arguments is String) onLaunchAction?.call(call.arguments as String);
    });
  }

  /// The action the app was opened with (cold start from the bubble), once.
  Future<String?> takeLaunchAction() async => _call<String>('takeLaunchAction');

  Future<T?> _call<T>(String m, [Object? args]) async {
    try {
      return await _ch.invokeMethod<T>(m, args);
    } on PlatformException {
      return null;
    } on MissingPluginException {
      return null;
    }
  }

  // ---------------- steps ----------------

  Future<bool> hasStepSensor() async => await _call<bool>('hasStepSensor') ?? false;
  Future<bool> askActivityPermission() async => await _call<bool>('activityPermission') ?? false;

  /// Takes a reading now, makes sure background sampling runs, and uploads steps per day.
  /// Returns today's steps, or null if there's no sensor or permission.
  Future<Map<String, int>?> syncSteps() async {
    if (!await hasStepSensor()) return null;
    if (!await askActivityPermission()) return null;
    await _call('scheduleStepSampling');
    await _call<int>('sampleSteps');
    final raw = await _call<String>('stepSamples') ?? '';
    final days = stepsPerDay(raw);
    if (days.isNotEmpty) {
      // Only days whose count changed since the last successful upload; failed ones are retried next time.
      final prefs = await SharedPreferences.getInstance();
      final sent = <String, int>{};
      try {
        (jsonDecode(prefs.getString(_sentKey) ?? '{}') as Map<String, dynamic>).forEach((k, v) => sent[k] = (v as num).toInt());
      } catch (_) {}
      final recent = days.entries.toList()..sort((a, b) => a.key.compareTo(b.key));
      final changed = recent.skip(recent.length > 35 ? recent.length - 35 : 0).where((e) => sent[e.key] != e.value).toList();
      if (changed.isNotEmpty) {
        try {
          await Api.instance.post('/v1/steps', {
            'days': [
              for (final e in changed) {'date': e.key, 'steps': e.value},
            ],
          });
          for (final e in changed) {
            sent[e.key] = e.value;
          }
          final newest = sent.keys.toList()..sort((a, b) => b.compareTo(a));
          await prefs.setString(_sentKey, jsonEncode({for (final k in newest.take(40)) k: sent[k]}));
        } catch (_) {
          /* uploaded next time */
        }
      }
    }
    return days;
  }

  /// Samples are "epochMs,count,bootEpochMs" lines from the step counter (counts reset at reboot).
  /// Each difference between two readings is credited to the day of the later reading.
  static Map<String, int> stepsPerDay(String raw) {
    final out = <String, int>{};
    int? prevCount, prevBoot;
    for (final line in raw.split('\n')) {
      final p = line.split(',');
      if (p.length < 3) continue;
      final t = int.tryParse(p[0]), c = int.tryParse(p[1]), boot = int.tryParse(p[2]);
      if (t == null || c == null || boot == null) continue;
      final rebooted = prevBoot != null && (boot - prevBoot).abs() > 120000;
      int delta = 0;
      if (prevCount != null) delta = (rebooted || c < prevCount) ? c : c - prevCount;
      prevCount = c;
      prevBoot = boot;
      final d = DateTime.fromMillisecondsSinceEpoch(t);
      final key = '${d.year}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';
      out[key] = (out[key] ?? 0) + (delta > 0 && delta < 60000 ? delta : 0);
    }
    return out;
  }

  // ---------------- screen time ----------------

  Future<bool> hasUsageAccess() async => await _call<bool>('usageAccess') ?? false;
  Future<void> openUsageAccessSettings() async => _call('openUsageAccessSettings');

  /// {total_minutes, top: [{app, minutes}]} since midnight, or null without usage access.
  Future<Map<String, dynamic>?> screenTimeToday() async {
    final r = await _call<Map<dynamic, dynamic>>('screenTimeToday');
    return r?.map((k, v) => MapEntry(k.toString(), v));
  }

  // ---------------- bubble over other apps ----------------

  Future<bool> canDrawOverlays() async => await _call<bool>('canDrawOverlays') ?? false;
  Future<void> openOverlaySettings() async => _call('openOverlaySettings');
  Future<bool> showBubble() async => await _call<bool>('showBubble') ?? false;
  Future<void> hideBubble() async => _call('hideBubble');
}
