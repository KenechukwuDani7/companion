import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:google_fonts/google_fonts.dart';

/// Design tokens (see the "Companion UI direction" doc).
class Palette {
  static const page = Color(0xFFFFFFFF);
  static const backdrop = Color(0xFFF2EDE6);
  static const text = Color(0xFF141414);
  static const secondary = Color(0xFF6B6B6B);
  static const tertiary = Color(0xFFA3A3A3);
  static const surface = Color(0xFFF5F5F4);
  static const surfacePressed = Color(0xFFECECEA);
  static const accent = Color(0xFFF7E3A1);
  static const accentDeep = Color(0xFFEFD27A);
  static const done = Color(0xFF5ED39A);
  static const progress = Color(0xFFFFB27A);
  static const info = Color(0xFFB9A8FF);
  static const alert = Color(0xFFF2A0B5);
}

class Radii {
  static const hero = 28.0;
  static const tile = 20.0;
  static const pill = 999.0;
}

class Space {
  static const page = 20.0;
  static const gap = 12.0;
  static const section = 24.0;
}

/// Motion: strong ease-out for UI, iOS-like drawer curve for sheets.
class Motion {
  static const easeOut = Cubic(0.23, 1, 0.32, 1);
  static const drawer = Cubic(0.32, 0.72, 0, 1);
  static const press = Duration(milliseconds: 120);
  static const sheetIn = Duration(milliseconds: 320);
  static const sheetOut = Duration(milliseconds: 220);

  static bool reduced(BuildContext context) => MediaQuery.maybeDisableAnimationsOf(context) ?? false;
}

class AppText {
  static TextStyle _inter(double size, FontWeight w, {double? height, Color color = Palette.text, double spacing = 0}) =>
      GoogleFonts.inter(fontSize: size, fontWeight: w, height: height, color: color, letterSpacing: spacing);

  static final headline = _inter(30, FontWeight.w400, height: 1.2, spacing: -0.6);
  static final hero = _inter(44, FontWeight.w300, height: 1.0, spacing: -1.2);
  static final title = _inter(17, FontWeight.w500, height: 1.3);
  static final body = _inter(15, FontWeight.w400, height: 1.4);
  static final bodyStrong = _inter(15, FontWeight.w500, height: 1.4);
  static final label = _inter(13, FontWeight.w400, height: 1.3, color: Palette.secondary);
  static final caption = _inter(11, FontWeight.w500, height: 1.2, color: Palette.secondary, spacing: 0.2);
  static final number = _inter(22, FontWeight.w400, height: 1.1, spacing: -0.4);
  static final money = _inter(52, FontWeight.w300, height: 1.0, spacing: -1.6);
  static final moneySecondary = _inter(34, FontWeight.w300, height: 1.0, spacing: -0.9);
  static final cardLabel = _inter(14, FontWeight.w500, height: 1.2);
}

ThemeData buildTheme() {
  final base = ThemeData(useMaterial3: true, brightness: Brightness.light);
  return base.copyWith(
    scaffoldBackgroundColor: Palette.page,
    colorScheme: base.colorScheme.copyWith(primary: Palette.text, onPrimary: Palette.page, surface: Palette.page, onSurface: Palette.text),
    textTheme: GoogleFonts.interTextTheme(base.textTheme).apply(bodyColor: Palette.text, displayColor: Palette.text),
    // Press feedback is the scale in Pressable; no ripple or highlight flash.
    splashFactory: NoSplash.splashFactory,
    highlightColor: Colors.transparent,
    splashColor: Colors.transparent,
    appBarTheme: const AppBarTheme(
      backgroundColor: Palette.page,
      elevation: 0,
      scrolledUnderElevation: 0,
      systemOverlayStyle: SystemUiOverlayStyle(statusBarColor: Colors.transparent, statusBarIconBrightness: Brightness.dark),
    ),
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      fillColor: Palette.surface,
      border: OutlineInputBorder(borderRadius: BorderRadius.circular(Radii.tile), borderSide: BorderSide.none),
      contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
      hintStyle: AppText.body.copyWith(color: Palette.tertiary),
    ),
  );
}
