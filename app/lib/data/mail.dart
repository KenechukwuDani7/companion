import 'package:url_launcher/url_launcher.dart';
import 'api.dart';

/// Opens an email in Gmail and marks it done in the app.
Future<void> openEmail(Map<String, dynamic> item) async {
  final account = item['account'] == 'work' ? 'ichaka@bent.com.ng' : 'ikennaexcel21@gmail.com';
  final thread = (item['threadId'] ?? item['gmailId']) as String;
  final url = Uri.parse('https://mail.google.com/mail/u/?authuser=${Uri.encodeComponent(account)}#all/$thread');
  Api.instance.post('/v1/inbox/${item['id']}/done', {'done': true}).catchError((_) => null);
  await launchUrl(url, mode: LaunchMode.externalApplication);
}
