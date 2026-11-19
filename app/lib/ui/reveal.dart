import 'package:flutter/material.dart';
import 'theme.dart';

/// First-load entrance: fade + 8 px rise, ease-out, with a short, slightly uneven stagger. Only on first load.
class Reveal extends StatefulWidget {
  const Reveal({super.key, required this.index, required this.child});
  final int index;
  final Widget child;
  @override
  State<Reveal> createState() => _RevealState();
}

class _RevealState extends State<Reveal> with SingleTickerProviderStateMixin {
  late final _c = AnimationController(vsync: this, duration: const Duration(milliseconds: 300));
  late final _a = CurvedAnimation(parent: _c, curve: Motion.easeOut);

  @override
  void initState() {
    super.initState();
    const delays = [0, 40, 75, 105, 130, 150, 165, 180];
    final d = widget.index < delays.length ? delays[widget.index] : 180;
    Future.delayed(Duration(milliseconds: d), () {
      if (mounted) _c.forward();
    });
  }

  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => AnimatedBuilder(
    animation: _a,
    builder: (context, child) => Opacity(
      opacity: _a.value,
      child: Transform.translate(offset: Offset(0, 8 * (1 - _a.value)), child: child),
    ),
    child: widget.child,
  );
}
