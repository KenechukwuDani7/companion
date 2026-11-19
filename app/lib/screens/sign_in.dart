import 'package:flutter/material.dart';

import '../config.dart';
import '../data/auth.dart';
import '../ui/pressable.dart';
import '../ui/theme.dart';

class SignInScreen extends StatefulWidget {
  const SignInScreen({super.key});
  @override
  State<SignInScreen> createState() => _SignInScreenState();
}

class _SignInScreenState extends State<SignInScreen> {
  bool _busy = false;
  String? _error;

  Future<void> _go() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await AuthService.signIn();
    } catch (e) {
      if (mounted) setState(() => _error = 'Sign-in didn\'t finish. Try again.');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    body: SafeArea(
      child: Padding(
        padding: const EdgeInsets.all(Space.page),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Spacer(),
            Text('Hi ${AppConfig.ownerName}.', style: AppText.headline),
            const SizedBox(height: 8),
            Text('Sign in to talk to ${AppConfig.assistantName}.', style: AppText.label),
            const Spacer(),
            if (_error != null)
              Padding(
                padding: const EdgeInsets.only(bottom: 12),
                child: Text(_error!, style: AppText.label),
              ),
            Pressable(
              onTap: _busy ? null : _go,
              child: Container(
                height: 56,
                alignment: Alignment.center,
                decoration: BoxDecoration(color: Palette.text, borderRadius: BorderRadius.circular(Radii.pill)),
                child: _busy
                    ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2, color: Palette.accent))
                    : Text('Continue with Google', style: AppText.bodyStrong.copyWith(color: Palette.page)),
              ),
            ),
          ],
        ),
      ),
    ),
  );
}
