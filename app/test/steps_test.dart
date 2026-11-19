import 'package:companion/data/device.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('steps per day survive a reboot and a midnight', () {
    final boot1 = DateTime(2026, 11, 19, 0, 0).millisecondsSinceEpoch;
    final boot2 = DateTime(2026, 11, 20, 7, 0).millisecondsSinceEpoch;
    int t(int d, int h) => DateTime(2026, 11, d, h).millisecondsSinceEpoch;
    final raw = [
      '${t(19, 8)},1000,$boot1', // first reading: baseline only
      '${t(19, 12)},4000,$boot1', // +3000 on the 19th
      '${t(19, 22)},6000,$boot1', // +2000
      '${t(20, 6)},6500,$boot1', // +500 on the 20th
      '${t(20, 8)},300,$boot2', // rebooted: counter restarted, +300
      '${t(20, 12)},2300,$boot2', // +2000
    ].join('\n');
    final d = Device.stepsPerDay(raw);
    expect(d['2026-11-19'], 5000);
    expect(d['2026-11-20'], 2800);
  });
}
