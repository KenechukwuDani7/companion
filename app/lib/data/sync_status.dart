import 'package:flutter/foundation.dart';

import 'api.dart';

/// The last background sync of both inboxes and OPay, so a failed source isn't mistaken for up-to-date data.
class SyncStatus extends ChangeNotifier {
  SyncStatus._();
  static final instance = SyncStatus._();

  DateTime? lastAttempt;
  bool running = false;

  /// Human-readable problems, e.g. "Work inbox: access expired: re-link this inbox". Empty when all is well.
  List<String> problems = [];

  Future<void>? _inFlight;

  /// Runs one sync; calls made while one is running share it.
  Future<void> run() => _inFlight ??= _run().whenComplete(() => _inFlight = null);

  Future<void> _run() async {
    running = true;
    notifyListeners();
    final out = <String>[];
    try {
      final r = await Api.instance.post('/v1/sync', null, const Duration(seconds: 120)) as Map<String, dynamic>;
      const names = {'personal': 'Personal inbox', 'work': 'Work inbox', 'opay': 'OPay'};
      for (final e in names.entries) {
        final v = r[e.key];
        if (v is Map && v['error'] != null && v['error'] != 'not linked') out.add('${e.value}: ${v['error']}');
      }
    } catch (e) {
      out.add(e is ApiException ? 'Sync: ${e.message}' : 'Couldn\'t reach the server to check for new mail and OPay.');
    }
    problems = out;
    lastAttempt = DateTime.now();
    running = false;
    notifyListeners();
  }
}
