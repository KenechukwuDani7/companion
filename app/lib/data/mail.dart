import 'package:url_launcher/url_launcher.dart';

import 'api.dart';

/// Opens an email in Gmail. Mail that needs action is only marked read (it stays in Needs you until you tap
/// Done); other mail is marked done. Returns false if Gmail couldn't be opened, so the row stays put.
Future<bool> openEmail(Map<String, dynamic> item) async {
  final account = item['account'] == 'work' ? 'ichaka@bent.com.ng' : 'ikennaexcel21@gmail.com';
  final thread = (item['threadId'] ?? item['gmailId']) as String;
  final url = Uri.parse('https://mail.google.com/mail/u/?authuser=${Uri.encodeComponent(account)}#all/$thread');
  bool opened;
  try {
    opened = await launchUrl(url, mode: LaunchMode.externalApplication);
  } catch (_) {
    opened = false;
  }
  if (opened) Api.instance.post('/v1/inbox/${item['id']}/opened').catchError((_) => null);
  return opened;
}

/// Whether the server says this item needs action (falls back to the kinds that usually do).
bool needsAction(Map<String, dynamic> it) =>
    it['needs_action'] == true || it['notify'] == true || it['kind'] == 'hiring_reply' || it['kind'] == 'bent_application';
