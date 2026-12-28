// static/calibration_spinner.js

const FLASH_DURATION_MS = 220;

export function createSpinnerController({
    getSpinnerEl,
    getRotorEl,
    getTargetBpm
}) {
    let audioCtx = null;
    let animId = null;
    let angle = 0;
    let accum = 0;
    let lastTs = null;
    let lastSpinCount = 0;

    function ensureAudio() {
        if (!audioCtx) {
            try {
                audioCtx = new (
                    window.AudioContext || window.webkitAudioContext
                )();
            } catch (e) {
                console.warn('Web Audio API not available', e);
            }
        }
        if (audioCtx?.state === 'suspended') {
            audioCtx.resume();
        }
    }

    function playClick() {
        if (!audioCtx) return;
        const now = audioCtx.currentTime;
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = 'square';
        osc.frequency.setValueAtTime(1200, now);
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.exponentialRampToValueAtTime(0.25, now + 0.002);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.06);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(now);
        osc.stop(now + 0.07);
    }

    function triggerRotations(count) {
        const spinnerEl = getSpinnerEl();
        const rotorEl = getRotorEl();
        if (!spinnerEl || !rotorEl) return;

        if (audioCtx?.state === 'suspended') {
            audioCtx.resume();
        }

        for (let i = 0; i < count; i++) {
            setTimeout(() => {
                playClick();
                const el = getSpinnerEl();
                if (el) {
                    el.classList.remove('spinner-flash');
                    void el.offsetWidth;
                    el.classList.add('spinner-flash');
                }
            }, i * FLASH_DURATION_MS);
        }
    }

    function frame(ts) {
        if (!lastTs) lastTs = ts;
        const dt = (ts - lastTs) / 1000.0;
        lastTs = ts;

        const targetBpm = getTargetBpm();
        const degDelta = dt * (targetBpm / 60.0) * 360;
        accum += degDelta;
        angle = accum % 360;

        const rotorEl = getRotorEl();
        if (rotorEl) {
            rotorEl.style.transform = `rotate(${angle}deg)`;
        }

        const spinCount = Math.floor(accum / 360);
        if (spinCount > lastSpinCount) {
            triggerRotations(spinCount - lastSpinCount);
            lastSpinCount = spinCount;
        }

        animId = requestAnimationFrame(frame);
    }

    function start() {
        if (animId) cancelAnimationFrame(animId);
        lastTs = null;
        accum = angle;
        lastSpinCount = Math.floor(accum / 360);
        animId = requestAnimationFrame(frame);
    }

    function stop() {
        if (animId) cancelAnimationFrame(animId);
        animId = null;
        lastTs = null;
    }

    function reset(flash = true, isRunning = false) {
        accum = 0;
        angle = 0;
        lastSpinCount = 0;

        const rotorEl = getRotorEl();
        if (rotorEl) {
            rotorEl.style.transform = 'rotate(0deg)';
        }

        lastTs = performance.now();
        if (isRunning && flash) {
            triggerRotations(1);
        }
    }

    return {
        ensureAudio,
        start,
        stop,
        reset,
        triggerRotations
    };
}
