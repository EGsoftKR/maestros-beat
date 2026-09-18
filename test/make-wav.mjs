import fs from 'fs';
import { synthTrack, writeWav } from './synth.mjs';
const tr = synthTrack({ duration: 70, bpm: 128, firstBeat: 0.43, sr: 44100 });
writeWav(process.argv[2] || 'cache/test_128bpm.wav', tr.samples, 44100, fs);
console.log('wrote', tr.onsets.length, 'onsets');
