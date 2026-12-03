import { useCallback, useRef, useState } from 'react';
import { ExpoSpeechRecognitionModule, useSpeechRecognitionEvent } from 'expo-speech-recognition';
import { toast } from './notify';

/*
 * Voice search. Every mic button in the app was decoration (one was a scripted
 * demo that always "heard" Jatinga). This listens with the phone's own speech
 * recogniser and hands back what was said.
 *
 * onPartial gets the words as they come; onFinal gets the finished phrase.
 * Indian English first: place and dish names are recognised far better than
 * with en-US.
 */
export function useVoiceSearch({ onPartial, onFinal } = {}) {
  const [listening, setListening] = useState(false);
  // Only the hook instance that started listening reacts to the shared events.
  const ownerRef = useRef(false);
  const lastRef = useRef('');

  useSpeechRecognitionEvent('start', () => {
    if (ownerRef.current) setListening(true);
  });
  useSpeechRecognitionEvent('end', () => {
    if (!ownerRef.current) return;
    ownerRef.current = false;
    setListening(false);
  });
  useSpeechRecognitionEvent('result', (event) => {
    if (!ownerRef.current) return;
    const text = String(event?.results?.[0]?.transcript || '').trim();
    if (!text) return;
    lastRef.current = text;
    if (event.isFinal) onFinal?.(text);
    else onPartial?.(text);
  });
  useSpeechRecognitionEvent('error', (event) => {
    if (!ownerRef.current) return;
    ownerRef.current = false;
    setListening(false);
    const code = String(event?.error || '');
    if (code === 'not-allowed') toast.error('Allow microphone access to search by voice.');
    else if (code === 'no-speech' || code === 'speech-timeout') toast.info("Didn't catch that. Tap the mic and try again.");
    else if (code !== 'aborted') toast.error('Voice search is not available right now.');
  });

  const start = useCallback(async () => {
    try {
      if (!ExpoSpeechRecognitionModule.isRecognitionAvailable()) {
        toast.error('Voice search is not available on this phone.');
        return;
      }
      const perm = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
      if (!perm.granted) {
        toast.error('Allow microphone access to search by voice.');
        return;
      }
      lastRef.current = '';
      ownerRef.current = true;
      ExpoSpeechRecognitionModule.start({ lang: 'en-IN', interimResults: true, continuous: false, maxAlternatives: 1 });
    } catch {
      ownerRef.current = false;
      setListening(false);
      toast.error('Voice search is not available right now.');
    }
  }, []);

  const stop = useCallback(() => {
    try {
      ExpoSpeechRecognitionModule.stop();
    } catch {
      // already stopped
    }
  }, []);

  const toggle = useCallback(() => (listening ? stop() : start()), [listening, start, stop]);

  return { listening, start, stop, toggle };
}
