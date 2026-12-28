package com.shepherdjerred.thestorm.voice.app;

/** Live handle to an optional voice-chat plugin adapter, free of voicechat API types. */
public interface VoiceBridge {

  int activeGroupCount();

  void close();
}
