import 'dart:convert';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:http/http.dart' as http;
import '../config.dart';

class ApiException implements Exception {
  ApiException(this.status, this.message, [this.body]);
  final int status;
  final String message;

  /// The error response body, when the server sent JSON.
  final Map<String, dynamic>? body;
  @override
  String toString() => 'API $status: $message';
}

/// Calls the backend with the signed-in user's Firebase ID token.
class Api {
  Api._();
  static final instance = Api._();
  final _client = http.Client();

  Future<String> idToken() async {
    final user = FirebaseAuth.instance.currentUser;
    if (user == null) throw ApiException(401, 'not signed in');
    return (await user.getIdToken())!;
  }

  Future<Map<String, String>> _headers({bool json = false}) async => {
    'authorization': 'Bearer ${await idToken()}',
    if (json) 'content-type': 'application/json',
  };

  Future<dynamic> get(String path, [Map<String, String>? query]) async {
    final uri = Uri.parse('${AppConfig.apiBase}$path').replace(queryParameters: query);
    final r = await _client.get(uri, headers: await _headers()).timeout(const Duration(seconds: 30));
    return _decode(r);
  }

  Future<dynamic> post(String path, [Object? body, Duration timeout = const Duration(seconds: 90)]) async {
    final r = await _client
        .post(Uri.parse('${AppConfig.apiBase}$path'), headers: await _headers(json: true), body: jsonEncode(body ?? {}))
        .timeout(timeout);
    return _decode(r);
  }

  Future<dynamic> delete(String path) async {
    final r = await _client.delete(Uri.parse('${AppConfig.apiBase}$path'), headers: await _headers()).timeout(const Duration(seconds: 30));
    return _decode(r);
  }

  dynamic _decode(http.Response r) {
    final body = r.body.isEmpty ? null : jsonDecode(r.body);
    if (r.statusCode >= 400) {
      throw ApiException(
        r.statusCode,
        (body is Map ? body['error'] : null)?.toString() ?? 'error',
        body is Map<String, dynamic> ? body : null,
      );
    }
    return body;
  }

  /// Wakes the Cloud Run instance so the first real request (or voice tap) doesn't wait for a cold start.
  Future<void> wake() async {
    try {
      await _client.get(Uri.parse('${AppConfig.apiBase}/health')).timeout(const Duration(seconds: 20));
    } catch (_) {}
  }
}
