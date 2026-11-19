/// App-wide constants.
class AppConfig {
  static const apiBase = 'https://companion-api-580966969970.us-east4.run.app';
  static const voiceUrl = 'wss://companion-api-580966969970.us-east4.run.app/v1/voice';

  /// Web OAuth client of the ichaka-companion Firebase project (google-services.json, client_type 3).
  static const googleServerClientId = '580966969970-qh3dvmthh0eqisruot8hfh2t3hakrlvg.apps.googleusercontent.com';

  static const assistantName = 'Ichaka';
  static const ownerName = 'Ikenna';

  /// The only Firebase account the server accepts (OWNER_UID on Cloud Run).
  static const ownerUid = 'HLqSa1rOJrO8cthNE0Pg7ldqsji1';
}
