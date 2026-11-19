import 'package:firebase_auth/firebase_auth.dart';
import 'package:firebase_core/firebase_core.dart';
import 'package:flutter/material.dart';

import 'assistant/bubble.dart';
import 'assistant/panel.dart';
import 'data/api.dart';
import 'screens/sign_in.dart';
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
      builder: (context, snap) => snap.data != null ? const Shell() : const SignInScreen(),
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
                  if (snap.data != null) const IchakaBubble(bottomInset: 84),
                  if (snap.data != null) const AssistantPanel(),
                ],
              ),
            ),
          ),
        ),
      ],
    ),
  );
}
