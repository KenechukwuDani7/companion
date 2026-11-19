import 'package:flutter/physics.dart';
import 'package:flutter/services.dart';
import 'package:flutter/material.dart';

import '../config.dart';
import '../ui/theme.dart';
import 'controller.dart';

/// The floating Ichaka bubble. Drag follows the finger 1:1; on release it is thrown with the release
/// velocity and springs to the nearest side edge. Past the top/bottom limits it moves with friction.
/// The animation can be caught mid-flight. Tap opens the assistant panel.
/// Counts dialogs, bottom sheets and pickers on the app's navigator, so the bubble (which sits above
/// every route) can step out of their way.
class PopupWatcher extends NavigatorObserver {
  PopupWatcher._();
  static final instance = PopupWatcher._();
  final open = ValueNotifier<int>(0);

  void _bump(Route<dynamic>? r, int d) {
    if (r is PopupRoute) open.value = (open.value + d).clamp(0, 99);
  }

  @override
  void didPush(Route<dynamic> route, Route<dynamic>? previousRoute) => _bump(route, 1);
  @override
  void didPop(Route<dynamic> route, Route<dynamic>? previousRoute) => _bump(route, -1);
  @override
  void didRemove(Route<dynamic> route, Route<dynamic>? previousRoute) => _bump(route, -1);
  @override
  void didReplace({Route<dynamic>? newRoute, Route<dynamic>? oldRoute}) {
    _bump(oldRoute, -1);
    _bump(newRoute, 1);
  }
}

class IchakaBubble extends StatefulWidget {
  const IchakaBubble({super.key, required this.bottomInset});

  /// Space to keep clear at the bottom (the tab bar).
  final double bottomInset;

  @override
  State<IchakaBubble> createState() => _IchakaBubbleState();
}

class _IchakaBubbleState extends State<IchakaBubble> with TickerProviderStateMixin {
  static const size = 56.0;
  static const margin = 12.0;
  static const _spring = SpringDescription(mass: 1, stiffness: 260, damping: 26); // ~0.4 s, slight overshoot

  late final AnimationController _x = AnimationController.unbounded(vsync: this);
  late final AnimationController _y = AnimationController.unbounded(vsync: this);
  bool _placed = false;
  bool _dragging = false;
  final _ctrl = AssistantController.instance;

  @override
  void initState() {
    super.initState();
    _ctrl.addListener(_onCtrl);
    PopupWatcher.instance.open.addListener(_onCtrl);
  }

  @override
  void dispose() {
    _ctrl.removeListener(_onCtrl);
    PopupWatcher.instance.open.removeListener(_onCtrl);
    _x.dispose();
    _y.dispose();
    super.dispose();
  }

  void _onCtrl() => setState(() {});

  ({double minX, double maxX, double minY, double maxY}) _bounds(Size s, EdgeInsets pad) =>
      (minX: margin, maxX: s.width - size - margin, minY: pad.top + margin, maxY: s.height - size - widget.bottomInset - margin);

  /// Rubber band: the further past the limit, the less it moves.
  double _rubber(double v, double min, double max) {
    if (v < min) return min - _dampen(min - v);
    if (v > max) return max + _dampen(v - max);
    return v;
  }

  double _dampen(double over) => (1 - 1 / (over / 120 + 1)) * 120;

  void _onStart(DragStartDetails _) {
    _x.stop();
    _y.stop();
    setState(() => _dragging = true);
  }

  void _onUpdate(DragUpdateDetails d, Size s, EdgeInsets pad) {
    final b = _bounds(s, pad);
    // Track the raw finger position separately so damping doesn't fight the finger.
    _rawX += d.delta.dx;
    _rawY += d.delta.dy;
    _x.value = _rubber(_rawX, b.minX, b.maxX);
    _y.value = _rubber(_rawY, b.minY, b.maxY);
  }

  double _rawX = 0, _rawY = 0;

  void _onEnd(DragEndDetails d, Size s, EdgeInsets pad) {
    setState(() => _dragging = false);
    final b = _bounds(s, pad);
    final v = d.velocity.pixelsPerSecond;
    // Project where a throw would land (decay), then pick the side.
    final projectedX = _x.value + v.dx * 0.2;
    final targetX = projectedX + size / 2 < s.width / 2 ? b.minX : b.maxX;
    final projectedY = (_y.value + v.dy * 0.2).clamp(b.minY, b.maxY);
    _x.animateWith(SpringSimulation(_spring, _x.value, targetX, v.dx));
    _y.animateWith(SpringSimulation(_spring, _y.value, projectedY, v.dy));
    _rawX = targetX;
    _rawY = projectedY;
    HapticFeedback.selectionClick();
  }

  @override
  Widget build(BuildContext context) {
    final mq = MediaQuery.of(context);
    final s = mq.size;
    final b = _bounds(s, mq.padding);
    // The first frame can arrive before Android reports the screen size; wait for a real size.
    if (s.width < 100 || s.height < 100) return const SizedBox.shrink();
    if (!_placed) {
      _x.value = b.maxX;
      _y.value = b.maxY - 8;
      _rawX = _x.value;
      _rawY = _y.value;
      _placed = true;
    } else if (!_dragging && !_x.isAnimating && !_y.isAnimating) {
      // Keep it on screen after a size change (keyboard, rotation): snap to the nearer side.
      final x = _x.value + size / 2 < s.width / 2 ? b.minX : b.maxX;
      final y = _y.value.clamp(b.minY, b.maxY);
      if (x != _x.value || y != _y.value) {
        _x.value = x;
        _y.value = y;
        _rawX = x;
        _rawY = y;
      }
    }
    // Hidden while the panel is open, and while a dialog, sheet or picker is on screen.
    final hidden = _ctrl.panelOpen || PopupWatcher.instance.open.value > 0;
    return AnimatedBuilder(
      animation: Listenable.merge([_x, _y]),
      builder: (context, child) => Positioned(left: _x.value, top: _y.value, child: child!),
      child: IgnorePointer(
        ignoring: hidden,
        child: AnimatedOpacity(
          opacity: hidden ? 0 : 1,
          duration: const Duration(milliseconds: 160),
          curve: Motion.easeOut,
          child: AnimatedScale(
            scale: hidden ? 0.9 : (_dragging ? 1.06 : 1),
            duration: const Duration(milliseconds: 160),
            curve: Motion.easeOut,
            child: GestureDetector(
              onPanStart: _onStart,
              onPanUpdate: (d) => _onUpdate(d, s, mq.padding),
              onPanEnd: (d) => _onEnd(d, s, mq.padding),
              onTap: () {
                HapticFeedback.lightImpact();
                _ctrl.openPanel();
              },
              child: Semantics(
                button: true,
                label: 'Talk to ${AppConfig.assistantName}',
                child: _BubbleFace(voice: _ctrl.voice, level: _ctrl.level),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _BubbleFace extends StatelessWidget {
  const _BubbleFace({required this.voice, required this.level});
  final VoiceState voice;
  final double level;

  @override
  Widget build(BuildContext context) {
    final active = voice == VoiceState.listening || voice == VoiceState.speaking;
    return SizedBox(
      width: _IchakaBubbleState.size,
      height: _IchakaBubbleState.size,
      child: Stack(
        clipBehavior: Clip.none,
        alignment: Alignment.center,
        children: [
          if (active)
            AnimatedContainer(
              duration: const Duration(milliseconds: 90),
              width: _IchakaBubbleState.size + 6 + level * 22,
              height: _IchakaBubbleState.size + 6 + level * 22,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                color: (voice == VoiceState.speaking ? Palette.accentDeep : Palette.accent).withValues(alpha: 0.55),
              ),
            ),
          Container(
            width: _IchakaBubbleState.size,
            height: _IchakaBubbleState.size,
            decoration: BoxDecoration(
              color: Palette.text,
              shape: BoxShape.circle,
              boxShadow: [BoxShadow(color: Colors.black.withValues(alpha: 0.18), blurRadius: 18, offset: const Offset(0, 6))],
            ),
            child: voice == VoiceState.connecting
                ? const Padding(
                    padding: EdgeInsets.all(18),
                    child: CircularProgressIndicator(strokeWidth: 2, color: Palette.accent),
                  )
                : const _VoiceGlyph(),
          ),
        ],
      ),
    );
  }
}

/// Five rounded bars, like the reference's waveform, in the accent yellow.
class _VoiceGlyph extends StatelessWidget {
  const _VoiceGlyph();
  @override
  Widget build(BuildContext context) => Center(
    child: Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        for (final h in const [8.0, 16.0, 22.0, 16.0, 8.0]) _bar(h),
      ],
    ),
  );

  Widget _bar(double h) => Container(
    width: 3,
    height: h,
    margin: const EdgeInsets.symmetric(horizontal: 1.5),
    decoration: BoxDecoration(color: Palette.accent, borderRadius: BorderRadius.circular(2)),
  );
}
