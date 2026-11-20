import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:timezone/data/latest.dart' as tzdata;
import 'package:timezone/timezone.dart' as tz;

import 'api.dart';

/// Phone notifications.
/// Scheduled on the phone: 9pm end-of-day check-in, Sunday morning weigh-in, DevCareer reminders 30 minutes before.
/// Pushed from the server (FCM): email that should notify (hiring replies, startup-program decisions or actions).
class Notifications {
  Notifications._();
  static final instance = Notifications._();

  final _local = FlutterLocalNotificationsPlugin();
  bool _ready = false;
  Future<void>? _initing;

  /// null = still trying, true = this phone gets email alerts, false = registration failed (see [pushProblem]).
  final pushRegistered = ValueNotifier<bool?>(null);
  String? pushProblem;
  bool _listening = false;

  /// "end_of_day" | "weigh_in" | "schedule" | "inbox"
  void Function(String open)? onOpen;

  static const _endOfDayId = 1, _weighInId = 2, _scheduleBase = 1000;
  static const _reminders = AndroidNotificationDetails(
    'reminders',
    'Reminders',
    channelDescription: 'End of day check-in, weigh-in, DevCareer sessions',
    importance: Importance.high,
    priority: Priority.high,
    groupKey: 'reminders',
  );
  static const _email = AndroidNotificationDetails(
    'email',
    'Email',
    channelDescription: 'Emails that need you',
    importance: Importance.high,
    groupKey: 'email',
  );

  /// Safe to call again after a failure; concurrent calls share one attempt.
  Future<void> init() async {
    if (_ready) return;
    await (_initing ??= _init().whenComplete(() => _initing = null));
  }

  Future<void> _init() async {
    tzdata.initializeTimeZones();
    tz.setLocalLocation(tz.getLocation('Africa/Lagos'));
    await _local.initialize(
      settings: const InitializationSettings(android: AndroidInitializationSettings('@mipmap/ic_launcher')),
      onDidReceiveNotificationResponse: (r) => onOpen?.call(r.payload ?? 'inbox'),
    );
    final android = _local.resolvePlatformSpecificImplementation<AndroidFlutterLocalNotificationsPlugin>();
    await android?.createNotificationChannel(const AndroidNotificationChannel('email', 'Email', importance: Importance.high));
    await android?.requestNotificationsPermission();
    // Opened from a notification while the app was closed.
    final launch = await _local.getNotificationAppLaunchDetails();
    if (launch?.didNotificationLaunchApp == true) onOpen?.call(launch!.notificationResponse?.payload ?? 'inbox');
    await _scheduleFixed();
    _ready = true; // reminders are set; push is retried separately
    _initPush();
  }

  tz.TZDateTime _next(int hour, int minute, {int? weekday}) {
    final now = tz.TZDateTime.now(tz.local);
    var t = tz.TZDateTime(tz.local, now.year, now.month, now.day, hour, minute);
    while (t.isBefore(now) || (weekday != null && t.weekday != weekday)) {
      t = t.add(const Duration(days: 1));
    }
    return t;
  }

  Future<void> _scheduleFixed() async {
    await _local.zonedSchedule(
      id: _endOfDayId,
      title: 'End of day',
      body: 'Tick off what you did and plan tomorrow.',
      scheduledDate: _next(21, 0),
      notificationDetails: const NotificationDetails(android: _reminders),
      androidScheduleMode: AndroidScheduleMode.exactAllowWhileIdle,
      matchDateTimeComponents: DateTimeComponents.time,
      payload: 'end_of_day',
    );
    await _local.zonedSchedule(
      id: _weighInId,
      title: 'Weekly weigh-in',
      body: 'Same scale, before breakfast. Log it in Move.',
      scheduledDate: _next(8, 0, weekday: DateTime.sunday),
      notificationDetails: const NotificationDetails(android: _reminders),
      androidScheduleMode: AndroidScheduleMode.exactAllowWhileIdle,
      matchDateTimeComponents: DateTimeComponents.dayOfWeekAndTime,
      payload: 'weigh_in',
    );
  }

  /// DevCareer items for the next two weeks, each 30 minutes before. Re-run on every app open.
  /// Retry email-alert registration (from the warning on Today).
  Future<void> retryPush() async {
    pushRegistered.value = null;
    await _initPush();
  }

  Future<void> scheduleTimetable() async {
    if (!_ready) return;
    try {
      final now = DateTime.now();
      String iso(DateTime d) => '${d.year}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';
      final r =
          await Api.instance.get('/v1/schedule', {'from': iso(now), 'to': iso(now.add(const Duration(days: 14)))}) as Map<String, dynamic>;
      for (var i = 0; i < 60; i++) {
        await _local.cancel(id: _scheduleBase + i);
      }
      var i = 0;
      for (final it in (r['items'] as List).cast<Map<String, dynamic>>()) {
        if (it['doneAt'] != null || i >= 60) continue;
        final parts = (it['time'] as String).split(':');
        final d = DateTime.parse(it['date'] as String);
        final at = tz.TZDateTime(
          tz.local,
          d.year,
          d.month,
          d.day,
          int.parse(parts[0]),
          int.parse(parts[1]),
        ).subtract(const Duration(minutes: 30));
        if (at.isBefore(tz.TZDateTime.now(tz.local))) continue;
        await _local.zonedSchedule(
          id: _scheduleBase + i++,
          title: 'DevCareer at ${it['time']}${it['tentative'] == true ? ' (tentative)' : ''}',
          body: it['title'] as String,
          scheduledDate: at,
          notificationDetails: const NotificationDetails(android: _reminders),
          androidScheduleMode: AndroidScheduleMode.exactAllowWhileIdle,
          payload: 'schedule',
        );
      }
    } catch (_) {
      /* tried again next open */
    }
  }

  // ---------------- push (email) ----------------

  /// Push registration can fail (no network, Play services busy, permission denied). It never stops the
  /// reminders above; it's retried, and the outcome is shown in the app.
  Future<void> _initPush() async {
    final fm = FirebaseMessaging.instance;
    try {
      final perm = await fm.requestPermission();
      if (perm.authorizationStatus == AuthorizationStatus.denied) {
        pushProblem = 'Notifications are turned off for Companion in Android settings.';
        pushRegistered.value = false;
        return;
      }
    } catch (_) {}
    Future<void> register(String? token) async {
      if (token == null) throw StateError('no push token');
      await Api.instance.post('/v1/devices', {'token': token}); // throws on failure, so the retry below sees it
    }

    for (var attempt = 0; attempt < 4; attempt++) {
      try {
        await register(await fm.getToken());
        pushRegistered.value = true;
        pushProblem = null;
        break;
      } catch (e) {
        pushProblem = e is ApiException
            ? 'The server didn\'t accept this phone: ${e.message}'
            : 'Couldn\'t register this phone for email alerts.';
        if (attempt == 3) pushRegistered.value = false;
        await Future<void>.delayed(Duration(seconds: 15 * (attempt + 1)));
      }
    }
    if (_listening) return;
    _listening = true;
    fm.onTokenRefresh.listen((t) => register(t).then((_) => pushRegistered.value = true, onError: (_) {}));
    // While the app is open, show the push as a normal notification.
    FirebaseMessaging.onMessage.listen((m) {
      final n = m.notification;
      if (n == null) return;
      _local.show(
        id: m.messageId.hashCode,
        title: n.title,
        body: n.body,
        notificationDetails: const NotificationDetails(android: _email),
        payload: 'inbox',
      );
    });
    FirebaseMessaging.onMessageOpenedApp.listen((_) => onOpen?.call('inbox'));
    try {
      if (await fm.getInitialMessage() != null) onOpen?.call('inbox');
    } catch (_) {}
  }
}
