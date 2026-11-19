import 'package:companion/ui/theme.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('palette accent is the pastel yellow', () {
    expect(Palette.accent.toARGB32(), 0xFFF7E3A1);
  });
}
