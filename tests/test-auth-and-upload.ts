/**
 * tests/test-auth-and-upload.ts
 * Automated tests for Caregiver Authentication (bcrypt + JWT), multi-user data isolation,
 * alert resolution & deduplication, Unknown/Uncertain Sound events, and Audio Upload chunk analysis.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

let testsPassed = 0;
let testsFailed = 0;

function assert(condition: boolean, testName: string) {
  if (condition) {
    console.log(`  ✓ PASS: ${testName}`);
    testsPassed++;
  } else {
    console.error(`  ✗ FAIL: ${testName}`);
    testsFailed++;
  }
}

function createWavBase64(chunks: number[][], sampleRate = 16000): string {
  const samples: number[] = [];
  for (const ch of chunks) {
    for (const s of ch) {
      samples.push(Math.max(-1, Math.min(1, s)));
    }
  }
  const numSamples = samples.length;
  const dataByteLength = numSamples * 2;
  const buf = Buffer.alloc(44 + dataByteLength);

  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataByteLength, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16); // PCM header size
  buf.writeUInt16LE(1, 20); // PCM format
  buf.writeUInt16LE(1, 22); // Mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28); // Byte rate
  buf.writeUInt16LE(2, 32); // Block align
  buf.writeUInt16LE(16, 34); // Bits per sample
  buf.write('data', 36);
  buf.writeUInt32LE(dataByteLength, 40);

  for (let i = 0; i < numSamples; i++) {
    buf.writeInt16LE(Math.round(samples[i] * 32767), 44 + i * 2);
  }
  return buf.toString('base64');
}

function makeSpeechChunk(sr = 16000): number[] {
  const out: number[] = [];
  for (let i = 0; i < sr; i++) {
    const t = i / sr;
    const env = 0.55 + 0.45 * Math.sin(2 * Math.PI * 3.5 * t);
    const voiced =
      0.35 * Math.sin(2 * Math.PI * 135 * t) +
      0.3 * Math.sin(2 * Math.PI * 520 * t) +
      0.22 * Math.sin(2 * Math.PI * 1300 * t) +
      0.12 * Math.sin(2 * Math.PI * 2400 * t);
    out.push(Math.max(-0.95, Math.min(0.95, env * voiced * 0.45)));
  }
  return out;
}

function makeSmokeChunk(sr = 16000): number[] {
  const out: number[] = [];
  for (let i = 0; i < sr; i++) {
    const t = i / sr;
    const gate = t % 0.5 < 0.35 ? 1.0 : 0.05;
    out.push(gate * 0.55 * Math.sin(2 * Math.PI * 3100 * t));
  }
  return out;
}

async function runTests() {
  const tempDbPath = path.join(os.tmpdir(), `echotrace-auth-test-${Date.now()}.db`);
  process.env.ECHOTRACE_DB_PATH = tempDbPath;

  const { getDb, closeDb, getEffectiveSetting, setUserSetting } = await import('../server/database/db.ts');
  const {
    signupCaregiver,
    loginCaregiver,
    verifyAuthToken,
    changeCaregiverPassword,
    requireAuth,
  } = await import('../server/services/authService.ts');
  const { processSoundDetection } = await import('../server/services/eventProcessor.ts');
  const { getAlerts, resolveAlert } = await import('../server/services/alertManager.ts');
  const { getDashboardInsights, getPeriodReport, generateCsvReport } = await import(
    '../server/services/reportGenerator.ts'
  );
  const {
    validateAudioFileMetadata,
    analyzeUploadedAudio,
    listAudioAnalyses,
    getAudioAnalysisById,
    deleteAudioAnalysis,
  } = await import('../server/services/audioAnalyzer.ts');
  const { UNKNOWN_SOUND_CLASS } = await import('../src/config.ts');

  try {
    const db = getDb();
    assert(db !== null, 'Isolated test database initialized');

    console.log('\n--- 1. Testing Caregiver Auth (Validation, Bcrypt, JWT, Password Change) ---');
    const badName = await signupCaregiver('A', 'valid@example.com', 'Password123!');
    assert(!badName.ok && badName.status === 400, 'Rejects too-short caregiver name');

    const badEmail = await signupCaregiver('Alice Caregiver', 'not-an-email', 'Password123!');
    assert(!badEmail.ok && badEmail.status === 400, 'Rejects invalid email format');

    const badPass = await signupCaregiver('Alice Caregiver', 'alice@example.com', 'short');
    assert(!badPass.ok && badPass.status === 400, 'Rejects short password (<8 chars)');

    const signupA = await signupCaregiver('Alice Caregiver', 'alice@example.com', 'CaregiverPass1!');
    assert(signupA.ok && Boolean(signupA.token) && signupA.user.email === 'alice@example.com', 'Caregiver A signed up with JWT');

    const dupSignup = await signupCaregiver('Alice Clone', 'ALICE@example.com', 'CaregiverPass2!');
    assert(!dupSignup.ok && dupSignup.status === 409, 'Rejects duplicate email case-insensitively with 409');

    const signupB = await signupCaregiver('Bob Caregiver', 'bob@example.com', 'CaregiverPass2!');
    assert(signupB.ok && signupA.ok && signupB.user.id !== signupA.user.id, 'Caregiver B created with distinct user ID');

    if (!signupA.ok || !signupB.ok) throw new Error('Signup setup failed');
    const userA = signupA.user;
    const userB = signupB.user;

    const storedRow = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(userA.id) as {
      password_hash: string;
    };
    assert(
      storedRow.password_hash.startsWith('$2') && storedRow.password_hash !== 'CaregiverPass1!',
      'Stored password is hashed with bcrypt (not plaintext)'
    );

    const wrongLogin = await loginCaregiver('alice@example.com', 'WrongPassword99');
    assert(!wrongLogin.ok && wrongLogin.status === 401, 'Rejects wrong password on login');

    const goodLogin = await loginCaregiver('alice@example.com', 'CaregiverPass1!');
    assert(goodLogin.ok && verifyAuthToken(goodLogin.token)?.id === userA.id, 'Valid login produces verifiable JWT');
    assert(verifyAuthToken('tampered.jwt.token') === null, 'Rejects tampered JWT token');

    // Middleware check
    let statusSent = 0;
    let nextCalled = false;
    const mockResUnauth = {
      status(code: number) {
        statusSent = code;
        return { json: () => undefined };
      },
    } as any;
    requireAuth({ headers: {} } as any, mockResUnauth, () => {
      nextCalled = true;
    });
    assert(statusSent === 401 && !nextCalled, 'requireAuth rejects request missing Bearer token with 401');

    const mockReqAuth = { headers: { authorization: `Bearer ${signupA.token}` } } as any;
    let authedNext = false;
    requireAuth(mockReqAuth, mockResUnauth, () => {
      authedNext = true;
    });
    assert(authedNext && mockReqAuth.user?.id === userA.id, 'requireAuth attaches verified user on valid Bearer token');

    // Password change
    const badChange = await changeCaregiverPassword(userA.id, 'IncorrectOld', 'NewSecurePass9!');
    assert(!badChange.ok && badChange.status === 401, 'Password change rejects incorrect current password');

    const okChange = await changeCaregiverPassword(userA.id, 'CaregiverPass1!', 'NewSecurePass9!');
    assert(okChange.ok, 'Password change succeeds with correct current password');
    const relogin = await loginCaregiver('alice@example.com', 'NewSecurePass9!');
    assert(relogin.ok, 'Caregiver logs in with newly updated password');

    console.log('\n--- 2. Testing Strict Multi-User Isolation, Alert Deduplication & Resolution ---');
    const nowMs = Date.now();
    const ts1 = new Date(nowMs - 20_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const ts2 = new Date(nowMs - 10_000).toISOString().replace(/\.\d{3}Z$/, 'Z');

    const smoke1 = processSoundDetection({
      user_id: userA.id,
      sound_class: 'Smoke detector, smoke alarm',
      confidence: 0.94,
      room: 'Kitchen',
      timestamp: ts1,
      source: 'microphone',
    });
    assert(smoke1.status === 'created' && Boolean(smoke1.alert), 'Smoke event creates Critical alert for User A');

    // Continuous / repeated smoke alarm 10s later (past 4s event cooldown, inside 3-min alert dedup window)
    const smoke2 = processSoundDetection({
      user_id: userA.id,
      sound_class: 'Smoke detector, smoke alarm',
      confidence: 0.96,
      room: 'Kitchen',
      timestamp: ts2,
      source: 'microphone',
    });
    assert(
      smoke2.status === 'created' && smoke2.alert === null,
      'Continuous repeated smoke alarm suppresses duplicate pending alert'
    );

    const userAAlerts = getAlerts(20, false, { userId: userA.id });
    const userBAlerts = getAlerts(20, false, { userId: userB.id });
    assert(userAAlerts.length === 1, `User A sees 1 alert (got ${userAAlerts.length})`);
    assert(userBAlerts.length === 0, 'User B cannot see User A alerts');

    // Cross-user alert resolve protection & resolve action
    const alertId = userAAlerts[0].id;
    const crossResolve = resolveAlert(alertId, userB.id);
    assert(!crossResolve, 'User B cannot resolve User A alert');

    const selfResolve = resolveAlert(alertId, userA.id);
    assert(selfResolve, 'User A can resolve their own alert');
    const resolvedList = getAlerts(20, false, { userId: userA.id, status: 'resolved' });
    assert(
      resolvedList.length === 1 && resolvedList[0].resolved === 1 && resolvedList[0].acknowledged === 1,
      'Resolved alert filter returns resolved & acknowledged alert'
    );

    // Unknown/Uncertain Sound persistence without alerting
    const uncertainEv = processSoundDetection({
      user_id: userA.id,
      sound_class: UNKNOWN_SOUND_CLASS,
      sound_category: 'Uncertain',
      confidence: 0.27,
      room: 'Living Room',
      source: 'microphone',
    });
    assert(
      uncertainEv.status === 'created' &&
        uncertainEv.event?.sound_category === 'Uncertain' &&
        uncertainEv.alert === null,
      'Low-confidence Unknown/Uncertain Sound logs safely without triggering alerts'
    );

    // Settings isolation
    setUserSetting(userA.id, 'confidence_threshold', '0.55');
    assert(getEffectiveSetting('confidence_threshold', userA.id) === '0.55', 'User A custom threshold stored');
    assert(getEffectiveSetting('confidence_threshold', userB.id) === '0.40', 'User B keeps default threshold');

    // Reports isolation
    const insightsA = getDashboardInsights(undefined, undefined, userA.id);
    const insightsB = getDashboardInsights(undefined, undefined, userB.id);
    assert(insightsA.totalAllTime >= 3 && insightsB.totalAllTime === 0, 'Dashboard insights strictly isolated per caregiver');

    const dailyA = getPeriodReport('daily', userA.id);
    assert(dailyA.totalEvents >= 3 && dailyA.uncertainEvents >= 1, 'Daily period report counts events and uncertain sounds');
    const csvB = generateCsvReport(undefined, undefined, userB.id);
    assert(!csvB.includes('Smoke detector'), 'User B CSV export contains zero User A events');

    console.log('\n--- 3. Testing Audio Upload Validation, Chunked Analysis & DB Persistence ---');
    assert(!validateAudioFileMetadata('malware.exe', 'application/octet-stream', 1024).valid, 'Rejects disallowed .exe extension');
    assert(!validateAudioFileMetadata('notes.wav', 'text/plain', 1024).valid, 'Rejects non-audio MIME type');
    assert(!validateAudioFileMetadata('huge.wav', 'audio/wav', 30 * 1024 * 1024).valid, 'Rejects file > 25 MB');
    assert(validateAudioFileMetadata('room_clip.mp3', 'audio/mpeg', 2048).valid, 'Accepts valid MP3 metadata');

    const wavB64 = createWavBase64([makeSpeechChunk(), makeSmokeChunk()], 16000);
    const analysisRes = await analyzeUploadedAudio({
      userId: userA.id,
      filename: 'living_room_check.wav',
      mimeType: 'audio/wav',
      fileSize: Buffer.from(wavB64, 'base64').length,
      room: 'Living Room',
      audio_base64: wavB64,
      sampleRate: 16000,
      logToTimeline: true,
    });

    assert(analysisRes.ok, 'Uploaded WAV audio analyzed successfully');
    if (analysisRes.ok) {
      const rec = analysisRes.analysis;
      assert(rec.chunks.length === 2, `Audio split and analyzed into 2 chunks (got ${rec.chunks.length})`);
      assert(rec.chunks[0].sound_class === 'Speech', `Chunk 0 detected Speech (got ${rec.chunks[0].sound_class})`);
      assert(
        rec.chunks[1].sound_class === 'Smoke detector, smoke alarm',
        `Chunk 1 detected Smoke detector (got ${rec.chunks[1].sound_class})`
      );
      assert(
        rec.important_events.some((e) => e.severity === 'Critical' && e.sound_class === 'Smoke detector, smoke alarm'),
        'Important Critical event extracted from uploaded audio'
      );

      // Verify persistence and cross-user isolation
      const listA = listAudioAnalyses(userA.id);
      const listB = listAudioAnalyses(userB.id);
      assert(listA.length === 1 && listB.length === 0, 'Saved audio analysis visible only to owning caregiver');
      assert(getAudioAnalysisById(rec.id, userB.id) === null, 'User B cannot fetch User A analysis by ID');
      assert(!deleteAudioAnalysis(rec.id, userB.id), 'User B cannot delete User A analysis');
      assert(deleteAudioAnalysis(rec.id, userA.id), 'User A can delete own saved analysis');
    }

    console.log(`\n========================================`);
    console.log(`Auth & Upload Test Results: ${testsPassed} Passed, ${testsFailed} Failed`);
    console.log(`========================================\n`);

    if (testsFailed > 0) {
      process.exitCode = 1;
    }
  } finally {
    closeDb();
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        if (fs.existsSync(`${tempDbPath}${suffix}`)) {
          fs.unlinkSync(`${tempDbPath}${suffix}`);
        }
      } catch {
        // ignore cleanup errors
      }
    }
  }
}

runTests().catch((err) => {
  console.error('Fatal auth/upload test error:', err);
  process.exit(1);
});
