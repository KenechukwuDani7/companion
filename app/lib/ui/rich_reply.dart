import 'package:flutter/material.dart';

/// Renders the small Markdown subset Ichaka's replies use: **bold**, headings, bullet and numbered
/// lists, `code` and [links](url) (shown as their text). Anything else shows as plain text.
class RichReply extends StatelessWidget {
  const RichReply(this.text, {super.key, required this.style});
  final String text;
  final TextStyle style;

  @override
  Widget build(BuildContext context) {
    final lines = text.replaceAll('\r', '').split('\n');
    final children = <Widget>[];
    for (final raw in lines) {
      final line = raw.trimRight();
      if (line.trim().isEmpty) {
        if (children.isNotEmpty) children.add(const SizedBox(height: 6));
        continue;
      }
      if (RegExp(r'^\s*(---+|\*\*\*+)\s*$').hasMatch(line)) continue; // horizontal rules
      final heading = RegExp(r'^\s*#{1,6}\s+(.*)$').firstMatch(line);
      final bullet = RegExp(r'^(\s*)[-*•]\s+(.*)$').firstMatch(line);
      final numbered = RegExp(r'^(\s*)(\d+[.)])\s+(.*)$').firstMatch(line);
      if (heading != null) {
        children.add(
          Text.rich(
            TextSpan(children: _inline(heading[1]!, style.copyWith(fontWeight: FontWeight.w600))),
            style: style,
          ),
        );
      } else if (bullet != null || numbered != null) {
        final indent = ((bullet?[1] ?? numbered?[1])!.length / 2).clamp(0, 3) * 12.0;
        final marker = bullet != null ? '•' : numbered![2]!;
        final body = bullet?[2] ?? numbered![3]!;
        children.add(
          Padding(
            padding: EdgeInsets.only(left: indent, top: 2),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                SizedBox(
                  width: marker.length > 2 ? 26 : 18,
                  child: Text(marker, style: style),
                ),
                Expanded(
                  child: Text.rich(TextSpan(children: _inline(body, style)), style: style),
                ),
              ],
            ),
          ),
        );
      } else {
        children.add(Text.rich(TextSpan(children: _inline(line, style)), style: style));
      }
    }
    return SelectionArea(
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: children),
    );
  }

  static final _token = RegExp(r'\*\*(.+?)\*\*|__(.+?)__|`([^`]+)`|\[([^\]]+)\]\([^)]+\)|(?<![*\w])\*([^*\n]+)\*(?!\*)');

  List<InlineSpan> _inline(String s, TextStyle base) {
    final spans = <InlineSpan>[];
    var i = 0;
    for (final m in _token.allMatches(s)) {
      if (m.start > i) spans.add(TextSpan(text: s.substring(i, m.start), style: base));
      if (m[1] != null || m[2] != null) {
        spans.add(
          TextSpan(
            text: m[1] ?? m[2],
            style: base.copyWith(fontWeight: FontWeight.w600),
          ),
        );
      } else if (m[3] != null) {
        spans.add(
          TextSpan(
            text: m[3],
            style: base.copyWith(fontFamily: 'monospace'),
          ),
        );
      } else if (m[4] != null) {
        spans.add(
          TextSpan(
            text: m[4],
            style: base.copyWith(decoration: TextDecoration.underline),
          ),
        );
      } else {
        spans.add(
          TextSpan(
            text: m[5],
            style: base.copyWith(fontStyle: FontStyle.italic),
          ),
        );
      }
      i = m.end;
    }
    if (i < s.length) spans.add(TextSpan(text: s.substring(i), style: base));
    return spans;
  }
}
