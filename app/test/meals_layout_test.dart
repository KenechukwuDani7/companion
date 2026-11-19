import 'package:companion/screens/meals.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';

void main() {
  setUpAll(() => GoogleFonts.config.allowRuntimeFetching = false);
  for (final (width, scale) in [(320.0, 2.0), (390.0, 1.0)]) {
    testWidgets('Meals has no overflow at ${width.toInt()} px, text ${scale}x', (tester) async {
      tester.view.physicalSize = Size(width * 3, 800 * 3);
      tester.view.devicePixelRatio = 3;
      addTearDown(tester.view.reset);
      final errors = <FlutterErrorDetails>[];
      final old = FlutterError.onError;
      FlutterError.onError = (d) {
        if (d.exceptionAsString().contains('overflowed')) errors.add(d);
      };
      await tester.pumpWidget(MaterialApp(
        home: MediaQuery(
          data: MediaQueryData(size: Size(width, 800), textScaler: TextScaler.linear(scale)),
          child: const Scaffold(body: MealsScreen()),
        ),
      ));
      await tester.pump(const Duration(milliseconds: 200));
      FlutterError.onError = old;
      expect(errors.map((e) => e.exceptionAsString().split('\n').first).toList(), isEmpty);
      expect(find.text('Snap meal'), findsOneWidget);
    });
  }
}
