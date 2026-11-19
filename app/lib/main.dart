import 'package:firebase_auth/firebase_auth.dart';
import 'package:firebase_core/firebase_core.dart';
import 'package:flutter/material.dart';

import 'assistant/bubble.dart';
import 'assistant/panel.dart';
import 'data/api.dart';
import 'screens/sign_in.dart';
import 'config.dart';
import 'data/auth.dart';
import 'shell.dart';
import 'ui/theme.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await Firebase.initializeApp();
  Api.instance.wake(); // warm the server before the first tap
  runApp(const CompanionApp());
}

final _homeAuth = FirebaseAuth.instance.authStateChanges();
final _overlayAuth = FirebaseAuth.instance.authStateChanges();

class CompanionApp extends StatelessWidget {
  const CompanionApp({super.key});

  // MaterialApp is built once. Signing in or out switches what `home` shows; changing MaterialApp.home
  // itself would be ignored, because the Navigator only reads its first route once.
  @override
  Widget build(BuildContext context) => MaterialApp(
    title: 'Companion',
    debugShowCheckedModeBanner: false,
    theme: buildTheme(),
    navigatorObservers: [PopupWatcher.instance],
    home: StreamBuilder<User?>(
      stream: _homeAuth,
      initialData: FirebaseAuth.instance.currentUser,
      builder: (context, snap) => snap.data == null
          ? const SignInScreen()
          : snap.data!.uid == AppConfig.ownerUid
          ? const Shell()
          : WrongAccountScreen(email: snap.data!.email),
    ),
    // The bubble and panel sit above every route, so they stay put when sub pages open.
    builder: (context, child) => Overlay(
      initialEntries: [
        OverlayEntry(
          builder: (context) => Material(
            type: MaterialType.transparency,
            child: StreamBuilder<User?>(
              stream: _overlayAuth,
              initialData: FirebaseAuth.instance.currentUser,
              builder: (context, snap) => Stack(
                children: [
                  child!,
                  if (snap.data?.uid == AppConfig.ownerUid) const IchakaBubble(bottomInset: 84),
                  if (snap.data?.uid == AppConfig.ownerUid) const AssistantPanel(),
                ],
              ),
            ),
          ),
        ),
      ],
    ),
  );
}

/// Signed in with a Google account that isn't the owner's: the server would refuse every request.
class WrongAccountScreen extends StatelessWidget {
  const WrongAccountScreen({super.key, this.email});
  final String? email;
  @override
  Widget build(BuildContext context) => Scaffold(
    body: SafeArea(
      child: Padding(
        padding: const EdgeInsets.all(Space.page),
        child: Column(
          mainAxisAlignment: MainAxisAlignment.center,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text('Wrong account', style: AppText.headline),
            const SizedBox(height: 12),
            Text(
              '${email ?? 'This account'} isn\'t ${AppConfig.ownerName}\'s, so Companion can\'t load anything. '
              'Sign out and sign in with ${AppConfig.ownerName}\'s Google account.',
              style: AppText.body,
            ),
            const SizedBox(height: 24),
            FilledButton(onPressed: AuthService.signOut, child: const Text('Sign out')),
          ],
        ),
      ),
    ),
  );
}
