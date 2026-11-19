import 'dart:async';
import 'dart:convert';
import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:flutter_pcm_sound/flutter_pcm_sound.dart';
import 'package:record/record.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

import '../config.dart';
import '../data/api.dart';

enum VoiceState { idle, connecting, listening, speaking }

class Proposal {
  Proposal(this.id, this.summary, this.tool, {this.status = 'pending'});
  final String id;
  final String summary;
  final String tool;
  String status; // pending | applied | dismissed | failed
  String? error;

  factory Proposal.fromJson(Map<String, dynamic> j) =>
      Proposal(j['id'] as String, j['summary'] as String? ?? '', j['tool'] as String? ?? '', status: j['status'] as String? ?? 'pending');

  Map<String, dynamic> toJson() => {'id': id, 'summary': summary, 'tool': tool, 'status': status};
}

/// A past conversation, kept on the phone.
class Conversation {
  Conversation(this.started, this.messages);
  final DateTime started;
  final List<ChatMessage> messages;

  String get title {
    final first = messages.firstWhere((m) => m.role == 'user' && m.historyText.isNotEmpty, orElse: () => messages.first);
    final t = first.historyText.replaceAll(RegExp(r'\s+'), ' ').trim();
    return t.isEmpty ? 'Conversation' : (t.length > 70 ? '${t.substring(0, 70)}…' : t);
  }

  Map<String, dynamic> toJson() => {'started': started.toIso8601String(), 'messages': messages.map((m) => m.toJson()).toList()};
  factory Conversation.fromJson(Map<String, dynamic> j) => Conversation(
    DateTime.tryParse(j['started'] as String? ?? '') ?? DateTime.now(),
    (j['messages'] as List? ?? []).map((m) => ChatMessage.fromJson(m as Map<String, dynamic>)).toList(),
  );
}

/// A photo or PDF attached to a typed message.
class Attachment {
  Attachment.image(this.bytes, this.mime, this.name) : kind = 'image';
  Attachment.pdf(this.bytes, this.name) : kind = 'pdf', mime = 'application/pdf';
  final String kind; // image | pdf
  final String mime;
  final String name;
  final Uint8List bytes;

  static const maxPerMessage = 4;

  Map<String, dynamic> toJson() => kind == 'image'
      ? {'kind': 'image', 'mime': mime, 'data': base64Encode(bytes)}
      : {'kind': 'pdf', 'name': name, 'data': base64Encode(bytes)};
}

class ChatMessage {
  ChatMessage(this.role, this.text, {List<Proposal>? proposals, this.spoken = false, this.attachments = const []})
    : proposals = proposals ?? [];
  final String role; // user | assistant
  String text;
  final List<Proposal> proposals;
  final bool spoken;
  final List<Attachment> attachments;

  /// Typed message whose request failed; the panel offers Retry.
  bool failed = false;

  /// Saved without file contents (just names), so history stays small.
  Map<String, dynamic> toJson() => {
    'role': role,
    'text': text,
    if (spoken) 'spoken': true,
    if (proposals.isNotEmpty) 'proposals': proposals.map((p) => p.toJson()).toList(),
    if (attachments.isNotEmpty) 'attachments': attachments.map((a) => {'kind': a.kind, 'mime': a.mime, 'name': a.name}).toList(),
  };

  factory ChatMessage.fromJson(Map<String, dynamic> j) => ChatMessage(
    j['role'] as String? ?? 'assistant',
    j['text'] as String? ?? '',
    spoken: j['spoken'] == true,
    proposals: (j['proposals'] as List? ?? []).map((p) => Proposal.fromJson(p as Map<String, dynamic>)).toList(),
    attachments: (j['attachments'] as List? ?? []).map((a) {
      final m = a as Map<String, dynamic>;
      return m['kind'] == 'pdf'
          ? Attachment.pdf(Uint8List(0), m['name'] as String? ?? 'file.pdf')
          : Attachment.image(Uint8List(0), m['mime'] as String? ?? 'image/jpeg', m['name'] as String? ?? 'photo');
    }).toList(),
  );

  /// What earlier turns look like to the server (attachments are only sent once, with their message).
  String get historyText {
    if (attachments.isEmpty) return text;
    final photos = attachments.where((a) => a.kind == 'image').length;
    final pdfs = attachments.where((a) => a.kind == 'pdf').map((a) => a.name).toList();
    final note = [if (photos > 0) '$photos photo${photos == 1 ? '' : 's'}', ...pdfs].join(', ');
    return '[attached: $note] $text'.trim();
  }
}

/// One assistant for the whole app: the bubble, the panel and every page talk to this.
class AssistantController extends ChangeNotifier {
  AssistantController._();
  static final instance = AssistantController._();

  final messages = <ChatMessage>[];
  bool thinking = false;
  String? error;

  // ---------------- history (kept on the phone) ----------------

  /// Past conversations, newest first.
  final history = <Conversation>[];
  DateTime _started = DateTime.now();
  bool _restored = false;
  Timer? _saveTimer;
  static const _prefsKey = 'assistant.v1';
  static const _maxConversations = 60;

  /// Loads the current conversation and history saved on the phone. Safe to call more than once.
  Future<void> restore() async {
    if (_restored) return;
    _restored = true;
    try {
      final raw = (await SharedPreferences.getInstance()).getString(_prefsKey);
      if (raw == null) return;
      final j = jsonDecode(raw) as Map<String, dynamic>;
      history
        ..clear()
        ..addAll((j['history'] as List? ?? []).map((c) => Conversation.fromJson(c as Map<String, dynamic>)));
      final cur = j['current'] as Map<String, dynamic>?;
      if (cur != null && messages.isEmpty) {
        final c = Conversation.fromJson(cur);
        _started = c.started;
        messages.addAll(c.messages);
      }
      super.notifyListeners();
    } catch (_) {
      /* a bad save shouldn't break the assistant */
    }
  }

  @override
  void notifyListeners() {
    super.notifyListeners();
    // Save at most every 2 s (voice level updates call this many times a second).
    if (_restored) _saveTimer ??= Timer(const Duration(seconds: 2), _save);
  }

  Future<void> _save() async {
    _saveTimer = null;
    try {
      final data = {
        'current': Conversation(_started, messages.length > 200 ? messages.sublist(messages.length - 200) : messages).toJson(),
        'history': history.take(_maxConversations).map((c) => c.toJson()).toList(),
      };
      await (await SharedPreferences.getInstance()).setString(_prefsKey, jsonEncode(data));
    } catch (_) {}
  }

  /// A typed reply still in flight would land in the new chat, so wait for it.
  bool get canStartNewChat => messages.isNotEmpty && !thinking;
  /// Files the current conversation into history and starts an empty one.
  /// Ends a live voice session first, so the new chat doesn't inherit what Ichaka heard.
  Future<void> newChat() async {
    if (thinking) return;
    if (voiceActive) await stopVoice();
    if (messages.isNotEmpty) history.insert(0, Conversation(_started, List.of(messages)));
    messages.clear();
    _started = DateTime.now();
    error = null;
    notifyListeners();
  }

  /// Reopens a past conversation (the current one goes into history).
  void openConversation(Conversation c) {
    if (thinking) return;
    history.remove(c);
    if (messages.isNotEmpty) history.insert(0, Conversation(_started, List.of(messages)));
    messages
      ..clear()
      ..addAll(c.messages);
    _started = c.started;
    notifyListeners();
  }

  void deleteConversation(Conversation c) {
    history.remove(c);
    notifyListeners();
  }

  /// What the user is looking at, sent with each request so "the 3k one" makes sense.
  String pageContext = 'Today';

  VoiceState voice = VoiceState.idle;

  /// Voice: Ichaka is working out an answer (the server's think step, a few seconds).
  bool voiceThinking = false;

  /// 0..1, for the ring around the bubble and the mic button.
  double level = 0;

  bool panelOpen = false;

  void setPage(String page) => pageContext = page;

  void openPanel() {
    panelOpen = true;
    notifyListeners();
  }

  void closePanel() {
    panelOpen = false;
    notifyListeners();
  }

  // ---------------- typed chat ----------------

  /// Whether a new message can be sent right now (not while a reply is still coming).
  bool get canSend => !thinking;

  /// Sends a typed message. Returns false if it wasn't accepted (a reply is still coming), so the composer
  /// keeps the draft. If the request then fails, the message is marked failed and can be retried.
  bool send(String text, {List<Attachment> attachments = const []}) {
    final t = text.trim();
    if ((t.isEmpty && attachments.isEmpty) || thinking) return false;
    // Voice can't see files, so a message with attachments always goes through typed chat.
    if (voice != VoiceState.idle && attachments.isEmpty) {
      _sendVoiceText(t);
      messages.add(ChatMessage('user', t));
      notifyListeners();
      return true;
    }
    final mine = ChatMessage('user', t, attachments: List.unmodifiable(attachments));
    messages.add(mine);
    _request(mine);
    return true;
  }

  /// Sends a failed message again, with its photos and PDFs.
  void retry(ChatMessage m) {
    if (thinking || !m.failed) return;
    m.failed = false;
    _request(m);
  }

  Future<void> _request(ChatMessage mine) async {
    final attachments = mine.attachments;
    thinking = true;
    error = null;
    notifyListeners();
    try {
      final history = messages.where((m) => m.historyText.isNotEmpty).toList();
      final recent = history.skip(math.max(0, history.length - 20));
      final r =
          await Api.instance.post('/v1/chat', {
                'messages': recent.map((m) => {'role': m.role, 'text': identical(m, mine) ? m.text : m.historyText}).toList(),
                'context': pageContext,
                if (attachments.isNotEmpty) 'attachments': attachments.map((a) => a.toJson()).toList(),
              }, const Duration(seconds: 150))
              as Map<String, dynamic>; // meal photos can take a while on NVIDIA's free tier
      final proposals = (r['proposals'] as List? ?? []).map((p) => Proposal.fromJson(p as Map<String, dynamic>)).toList();
      messages.add(ChatMessage('assistant', r['reply'] as String? ?? '', proposals: proposals));
    } catch (e) {
      mine.failed = true;
      error = e is ApiException ? e.message : 'Couldn\'t reach ${AppConfig.assistantName}. Check your connection.';
    } finally {
      thinking = false;
      notifyListeners();
    }
  }

  /// Apply or Dismiss. The card says Applied only once the server confirms the change is saved; on a
  /// conflict it takes the server's status, and on a network failure it goes back to pending for a retry.
  Future<void> resolve(Proposal p, bool apply) async {
    if (p.status != 'pending') return;
    p.status = apply ? 'applying' : 'dismissing';
    p.error = null;
    notifyListeners();
    try {
      await Api.instance.post('/v1/proposals/${p.id}/${apply ? 'apply' : 'dismiss'}');
      p.status = apply ? 'applied' : 'dismissed';
    } catch (e) {
      final String? server = e is ApiException ? (e.body?['status'] as String?) : null;
      if (server == 'applying') {
        p.status = 'pending';
        p.error = 'Still saving. Tap Apply again in a moment.';
      } else if (server != null) {
        p.status = server;
        if (server == 'failed') p.error = e is ApiException ? e.message : null;
      } else if (e is ApiException && e.status == 422) {
        p.status = 'failed';
        p.error = e.message;
      } else {
        p.status = 'pending';
        p.error = 'Couldn\'t reach the server. Try again.';
      }
    }
    notifyListeners();
  }

  // ---------------- live voice ----------------

  WebSocketChannel? _ws;
  StreamSubscription? _wsSub;
  final _recorder = AudioRecorder();
  StreamSubscription<Uint8List>? _micSub;
  bool _pcmReady = false;
  ChatMessage? _liveUser;
  ChatMessage? _liveAssistant;
  Timer? _levelDecay;

  bool get voiceActive => voice != VoiceState.idle;

  Future<void> toggleVoice() => voiceActive ? stopVoice() : startVoice();

  /// Mic button: while Ichaka is talking it interrupts (stops playback, opens the mic); otherwise starts/stops voice.
  Future<void> micPressed() async {
    if (voice == VoiceState.speaking) return interrupt();
    return toggleVoice();
  }

  /// Stop Ichaka mid-sentence and listen.
  Future<void> interrupt() async {
    _playbackEnd = DateTime.now();
    _interruptedAt = DateTime.now();
    await _flushPlayback();
    voice = VoiceState.listening;
    notifyListeners();
  }

  /// When the speaker will have finished playing everything queued so far.
  DateTime _playbackEnd = DateTime.fromMillisecondsSinceEpoch(0);

  /// After a tap-to-interrupt, drop the rest of Ichaka's current reply.
  DateTime? _interruptedAt;
  static const _echoTail = Duration(milliseconds: 350);

  /// Mic level (0..1 scale used by _rms) that counts as the user speaking over Ichaka, after echo cancellation.
  static const _bargeInLevel = 0.32;
  int _loudChunks = 0;

  bool get _speakerBusy => DateTime.now().isBefore(_playbackEnd.add(_echoTail));

  Future<void> startVoice() async {
    if (voiceActive) return;
    if (!await _recorder.hasPermission()) {
      // asks for the mic the first time
      error = 'Microphone permission is needed to talk to ${AppConfig.assistantName}.';
      notifyListeners();
      return;
    }
    error = null;
    voice = VoiceState.connecting;
    notifyListeners();
    try {
      final token = await Api.instance.idToken();
      final ws = WebSocketChannel.connect(Uri.parse(AppConfig.voiceUrl));
      _ws = ws;
      await ws.ready.timeout(const Duration(seconds: 15));
      _wsSub = ws.stream.listen(
        _onWs,
        onDone: () => _cleanup(),
        onError: (_) => _cleanup(error: 'Voice connection dropped.'),
      );
      ws.sink.add(jsonEncode({'type': 'start', 'token': token, 'context': pageContext}));
    } catch (e) {
      await _cleanup(error: 'Couldn\'t start voice. Check your connection.');
    }
  }

  Future<void> stopVoice() async {
    try {
      _ws?.sink.add(jsonEncode({'type': 'stop'}));
    } catch (_) {}
    await _cleanup();
  }

  void _sendVoiceText(String t) {
    try {
      _ws?.sink.add(jsonEncode({'type': 'text', 'text': t}));
    } catch (_) {}
  }

  Future<void> _onWs(dynamic data) async {
    if (data is List<int>) {
      // Ichaka's voice: 24 kHz mono PCM16 little-endian.
      final bytes = data is Uint8List ? data : Uint8List.fromList(data);
      if (!_pcmReady) return;
      // The rest of a reply the user just cut off: don't play it.
      if (_interruptedAt != null && DateTime.now().difference(_interruptedAt!) < const Duration(seconds: 8)) return;
      final now = DateTime.now();
      final start = _playbackEnd.isAfter(now) ? _playbackEnd : now;
      _playbackEnd = start.add(Duration(microseconds: (bytes.length ~/ 2) * 1000000 ~/ 24000));
      voice = VoiceState.speaking;
      voiceThinking = false;
      _setLevel(_rms(bytes));
      await FlutterPcmSound.feed(PcmArrayInt16(bytes: ByteData.sublistView(bytes)));
      return;
    }
    final m = jsonDecode(data as String) as Map<String, dynamic>;
    switch (m['type']) {
      case 'ready':
        await _startAudio();
        voice = VoiceState.listening;
        break;
      case 'transcript':
        final role = m['role'] == 'USER' ? 'user' : 'assistant';
        final text = (m['text'] as String? ?? '').trim();
        if (text.isEmpty) break;
        if (role == 'user') {
          _liveAssistant = null;
          _interruptedAt = null; // the user is speaking again: the next reply is new
          if (_liveUser == null) {
            _liveUser = ChatMessage('user', text, spoken: true);
            messages.add(_liveUser!);
          } else {
            _liveUser!.text = '${_liveUser!.text} $text';
          }
        } else {
          _liveUser = null;
          if (_liveAssistant == null) {
            _liveAssistant = ChatMessage('assistant', text, spoken: true);
            messages.add(_liveAssistant!);
          } else {
            _liveAssistant!.text = '${_liveAssistant!.text} $text';
          }
        }
        break;
      case 'proposal':
        final p = Proposal.fromJson(m['proposal'] as Map<String, dynamic>);
        final target = _liveAssistant ?? ChatMessage('assistant', '', spoken: true);
        if (_liveAssistant == null) {
          _liveAssistant = target;
          messages.add(target);
        }
        target.proposals.add(p);
        break;
      case 'thinking':
        voiceThinking = true;
        break;
      case 'interrupted':
        voiceThinking = false;
        _interruptedAt = null;
        _playbackEnd = DateTime.now();
        await _flushPlayback();
        voice = VoiceState.listening;
        break;
      case 'turn_end':
        _liveUser = null;
        _interruptedAt = null;
        voice = VoiceState.listening;
        break;
      case 'error':
        error = m['message'] as String?;
        break;
      case 'closed':
        await _cleanup();
        return;
    }
    notifyListeners();
  }

  Future<void> _startAudio() async {
    await FlutterPcmSound.setup(sampleRate: 24000, channelCount: 1);
    await FlutterPcmSound.setFeedThreshold(8000);
    _pcmReady = true;
    final stream = await _recorder.startStream(
      const RecordConfig(
        encoder: AudioEncoder.pcm16bits,
        sampleRate: 16000,
        numChannels: 1,
        echoCancel: true,
        noiseSuppress: true,
        autoGain: true,
        // Call-style capture: the phone's echo canceller removes what the speaker is playing.
        androidConfig: AndroidRecordConfig(
          audioSource: AndroidAudioSource.voiceCommunication,
          audioManagerMode: AudioManagerMode.modeInCommunication,
          speakerphone: true,
        ),
      ),
    );
    _micSub = stream.listen((chunk) {
      // Gate: while Ichaka is speaking (plus a short tail), send silence so its own voice can't come back as the user's.
      // But if the mic hears clearly louder sound than echo for ~200 ms, that's the user talking over it: stop and listen.
      var busy = _speakerBusy;
      if (busy) {
        final lvl = _rms(chunk);
        _loudChunks = lvl > _bargeInLevel ? _loudChunks + 1 : 0;
        if (_loudChunks >= 3) {
          _loudChunks = 0;
          interrupt();
          busy = false;
        }
      } else {
        _loudChunks = 0;
      }
      try {
        _ws?.sink.add(busy ? Uint8List(chunk.length) : chunk);
      } catch (_) {}
      if (!busy && voice != VoiceState.speaking) _setLevel(_rms(chunk));
      if (!busy && voice == VoiceState.speaking) {
        voice = VoiceState.listening;
        notifyListeners();
      }
    });
  }

  Future<void> _flushPlayback() async {
    if (!_pcmReady) return;
    await FlutterPcmSound.release();
    await FlutterPcmSound.setup(sampleRate: 24000, channelCount: 1);
    await FlutterPcmSound.setFeedThreshold(8000);
  }

  Future<void> _cleanup({String? error}) async {
    if (voice == VoiceState.idle && _ws == null) return;
    await _micSub?.cancel();
    _micSub = null;
    try {
      await _recorder.stop();
    } catch (_) {}
    await _wsSub?.cancel();
    _wsSub = null;
    try {
      await _ws?.sink.close();
    } catch (_) {}
    _ws = null;
    if (_pcmReady) {
      try {
        await FlutterPcmSound.release();
      } catch (_) {}
      _pcmReady = false;
    }
    _liveUser = null;
    _liveAssistant = null;
    _playbackEnd = DateTime.fromMillisecondsSinceEpoch(0);
    _interruptedAt = null;
    voice = VoiceState.idle;
    voiceThinking = false;
    level = 0;
    if (error != null) this.error = error;
    notifyListeners();
  }

  static double _rms(Uint8List b) {
    final d = ByteData.sublistView(b);
    final n = b.length ~/ 2;
    if (n == 0) return 0;
    double sum = 0;
    for (var i = 0; i < n; i += 4) {
      final s = d.getInt16(i * 2, Endian.little) / 32768.0;
      sum += s * s;
    }
    return math.min(1, math.sqrt(sum / (n / 4)) * 4);
  }

  void _setLevel(double v) {
    // Rise fast, fall slowly, so the ring reads as a voice, not noise.
    level = v > level ? v : level * 0.85 + v * 0.15;
    notifyListeners();
    _levelDecay?.cancel();
    _levelDecay = Timer(const Duration(milliseconds: 250), () {
      level = 0;
      notifyListeners();
    });
  }
}
