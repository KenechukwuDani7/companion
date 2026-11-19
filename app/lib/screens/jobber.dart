import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:url_launcher/url_launcher.dart';

import '../assistant/controller.dart';
import '../data/api.dart';
import '../ui/pressable.dart';
import '../ui/theme.dart';
import '../ui/widgets.dart';

/// Jobber (sub page of Today), your own Jobber account only: matched jobs, and the cold email page
/// (hiring managers, recruiters and company inboxes). Read-only here; changes are made in Jobber.
class JobberScreen extends StatefulWidget {
  const JobberScreen({super.key, this.digestUrl});

  /// Your Jobber page, from the morning digest email.
  final String? digestUrl;
  @override
  State<JobberScreen> createState() => _JobberScreenState();
}

class _JobberScreenState extends State<JobberScreen> {
  Map<String, dynamic>? _f;
  String? _error;
  String _tab = 'jobs';

  @override
  void initState() {
    super.initState();
    AssistantController.instance.setPage('Jobber');
    _load();
  }

  @override
  void dispose() {
    AssistantController.instance.setPage('Today');
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final f = await Api.instance.get('/v1/jobber') as Map<String, dynamic>;
      if (mounted) setState(() => (_f = f, _error = null));
    } catch (e) {
      if (mounted) setState(() => _error = e is ApiException ? e.message : 'Couldn\'t reach Jobber.');
    }
  }

  Future<void> _open(String? url) async {
    if (url == null || url.isEmpty) return;
    await launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication);
  }

  @override
  Widget build(BuildContext context) {
    final jobs = ((_f?['jobs'] as List?) ?? []).cast<Map<String, dynamic>>();
    final contacts = ((_f?['contacts'] as List?) ?? []).cast<Map<String, dynamic>>();
    final spend = (_f?['ai_spend'] as Map?) ?? {};
    final named = contacts.where((c) => c['email_status'] != 'company_source').length;
    return Scaffold(
      body: PageList(
        onRefresh: _load,
        topGap: 8,
        children: [
          Row(
            children: [
              RoundIconButton(icon: Icons.chevron_left_rounded, label: 'Back', onTap: () => Navigator.pop(context)),
              const Spacer(),
              Text('Jobber', style: AppText.title),
              const Spacer(),
              if (widget.digestUrl != null)
                RoundIconButton(icon: Icons.north_east_rounded, label: 'Open Jobber', onTap: () => _open(widget.digestUrl))
              else
                const SizedBox(width: 44),
            ],
          ),
          const SizedBox(height: Space.section),
          if (_error != null) Text(_error!, style: AppText.label),
          if (_f != null) ...[
            Row(
              children: [
                Expanded(child: SurfaceCard(child: Stat('Open jobs', '${jobs.length}'))),
                const SizedBox(width: Space.gap),
                Expanded(
                  child: SurfaceCard(child: Stat('To cold email', '${contacts.length}', sub: '$named named')),
                ),
                const SizedBox(width: Space.gap),
                Expanded(
                  child: SurfaceCard(
                    child: Stat('AI today', '\$${((spend['today_usd'] as num?) ?? 0).toStringAsFixed(2)}', sub: 'all of Jobber'),
                  ),
                ),
              ],
            ),
            const SizedBox(height: Space.gap),
            ChoicePills<String>(
              options: const {'jobs': 'Matched jobs', 'contacts': 'Cold email'},
              value: _tab,
              onChanged: (v) => setState(() => _tab = v),
            ),
            const SizedBox(height: Space.gap),
            if (_tab == 'jobs') ...[
              for (final j in jobs.take(100)) ...[_job(j), const SizedBox(height: 8)],
            ] else ...[
              Text('From your cold email page in Jobber. Emails aren\'t checked for delivery.', style: AppText.label),
              const SizedBox(height: 8),
              for (final c in contacts) ...[_contact(c), const SizedBox(height: 8)],
            ],
          ],
        ],
      ),
    );
  }

  Widget _job(Map<String, dynamic> j) => SurfaceCard(
    onTap: () => _open(j['url'] as String?),
    child: Row(
      children: [
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(j['title'] as String? ?? '', style: AppText.bodyStrong, maxLines: 2, overflow: TextOverflow.ellipsis),
              const SizedBox(height: 2),
              Text(
                [
                  j['company'],
                  if ((j['location'] as String?)?.isNotEmpty == true) j['location'],
                  if (j['deadline'] != null) 'closes ${shortDate(j['deadline'] as String)}',
                ].join(' · '),
                style: AppText.label,
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
              ),
            ],
          ),
        ),
        const SizedBox(width: 12),
        if (j['score'] != null) Text('${(j['score'] as num).round()}%', style: AppText.bodyStrong),
      ],
    ),
  );

  Widget _contact(Map<String, dynamic> c) {
    final inbox = c['email_status'] == 'company_source';
    final email = c['email'] as String?;
    return SurfaceCard(
      onTap: () => _contactSheet(c),
      child: Row(
        children: [
          Container(
            width: 40,
            height: 40,
            alignment: Alignment.center,
            decoration: const BoxDecoration(color: Palette.page, shape: BoxShape.circle),
            child: Icon(inbox ? Icons.business_outlined : Icons.person_outline_rounded, size: 20),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(c['name'] as String? ?? '', style: AppText.bodyStrong, maxLines: 1, overflow: TextOverflow.ellipsis),
                Text(
                  [c['title'], c['company']].where((x) => x != null && '$x'.isNotEmpty).join(' · '),
                  style: AppText.label,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                ),
              ],
            ),
          ),
          const SizedBox(width: 8),
          Icon(email != null ? Icons.mail_outline_rounded : Icons.link_rounded, size: 18, color: Palette.secondary),
        ],
      ),
    );
  }

  Future<void> _contactSheet(Map<String, dynamic> c) async {
    final email = c['email'] as String?;
    final how = switch (c['email_status']) {
      'public_source' => 'found on a public page',
      'company_source' => 'company inbox',
      'user_entered' => 'you added it',
      'provider_returned' => 'from a contact provider',
      _ => 'no email',
    };
    await showFormSheet<void>(
      context,
      title: c['name'] as String? ?? 'Contact',
      builder: (ctx) => Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text([c['title'], c['company'], c['location']].where((x) => x != null && '$x'.isNotEmpty).join(' · '), style: AppText.body),
          if ((c['reason'] as String?)?.isNotEmpty == true) ...[
            const SizedBox(height: 10),
            Text(c['reason'] as String, style: AppText.label),
          ],
          if (c['news_title'] != null) ...[const SizedBox(height: 10), Text('In the news: ${c['news_title']}', style: AppText.label)],
          const SizedBox(height: 10),
          Text('Status: ${c['status'] ?? 'saved'}${email != null ? ' · email $how' : ''}', style: AppText.label),
          const SizedBox(height: 16),
          if (email != null) ...[
            PillButton(
              'Email ${email.length > 28 ? 'them' : email}',
              icon: Icons.mail_outline_rounded,
              onTap: () {
                final subject = (c['subject'] as String?) ?? '';
                final body = (c['body'] as String?) ?? '';
                launchUrl(Uri.parse('mailto:$email?subject=${Uri.encodeComponent(subject)}&body=${Uri.encodeComponent(body)}'));
              },
            ),
            const SizedBox(height: 10),
            PillButton(
              'Copy email',
              primary: false,
              onTap: () {
                Clipboard.setData(ClipboardData(text: email));
                Navigator.pop(ctx);
              },
            ),
            const SizedBox(height: 10),
          ],
          if (c['profile_url'] != null)
            PillButton('Open profile', primary: false, icon: Icons.north_east_rounded, onTap: () => _open(c['profile_url'] as String?)),
        ],
      ),
    );
  }
}
