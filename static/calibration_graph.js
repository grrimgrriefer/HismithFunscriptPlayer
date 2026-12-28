// static/calibration_graph.js

import { roundBpm } from './calibration_engine.js';

export function formatMappingSummary(calibratedBpms, presets) {
    return presets
        .map((p) =>
            calibratedBpms[p] === undefined || calibratedBpms[p] === null
                ? `${p}%: (not calibrated)`
                : `${p}%: ${roundBpm(calibratedBpms[p])} BPM`
        )
        .join(' | ');
}

export function renderMappingGraph(
    canvas,
    { bpmMapping = [], calibratedPoints = [] }
) {
    if (!canvas) return;

    const cssWidth = canvas.clientWidth;
    if (cssWidth <= 0) return;

    const dpr = window.devicePixelRatio || 1;
    const cssHeight = 120;
    canvas.width = Math.floor(cssWidth * dpr);
    canvas.height = Math.floor(cssHeight * dpr);
    canvas.style.height = `${cssHeight}px`;

    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssWidth, cssHeight);

    const plottedCalPoints = calibratedPoints.map(([bpm, intensity]) => [
        intensity,
        roundBpm(bpm)
    ]);

    const pad = 12;
    const iRange = 100;
    const bRange = Math.max(270, ...plottedCalPoints.map((pt) => pt[1]));

    const xFor = (i) => pad + (i / iRange) * (cssWidth - pad * 2);
    const yFor = (b) => cssHeight - pad - (b / bRange) * (cssHeight - pad * 2);

    ctx.strokeStyle = '#333';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let j = 0; j <= 4; j++) {
        const x = xFor(j * 25);
        ctx.moveTo(x, pad);
        ctx.lineTo(x, cssHeight - pad);

        const y = yFor((j / 4) * bRange);
        ctx.moveTo(pad, y);
        ctx.lineTo(cssWidth - pad, y);
    }
    ctx.stroke();

    function drawPolyline(points, lineColor, dotColor) {
        if (points.length === 0) return;

        ctx.strokeStyle = lineColor;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(xFor(points[0][0]), yFor(points[0][1]));
        for (let i = 1; i < points.length; i++) {
            ctx.lineTo(xFor(points[i][0]), yFor(points[i][1]));
        }
        ctx.stroke();

        for (const pt of points) {
            ctx.beginPath();
            ctx.arc(xFor(pt[0]), yFor(pt[1]), 3, 0, Math.PI * 2);
            ctx.fillStyle = dotColor;
            ctx.fill();
        }
    }

    const baselinePoints = bpmMapping.map(([bpm, intensity]) => [
        intensity,
        roundBpm(bpm)
    ]);
    drawPolyline(baselinePoints, 'rgba(0,200,0,0.95)', '#fff');

    if (plottedCalPoints.length > 1) {
        drawPolyline(
            plottedCalPoints,
            'rgba(255,140,0,0.95)',
            'rgba(255,140,0,0.95)'
        );
    }

    ctx.fillStyle = '#ddd';
    ctx.font = '10px sans-serif';
    ctx.fillText('0%', pad, cssHeight - 2);
    ctx.fillText('100%', cssWidth - pad - 24, cssHeight - 2);
    ctx.fillText('Intensity →', cssWidth / 2 - 30, cssHeight - 2);

    ctx.save();
    ctx.translate(6, cssHeight / 2 + 15);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('BPM', 0, 0);
    ctx.restore();

    const legendLeft = cssWidth - pad - 120;
    const legendTop = 12;
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(0,200,0,0.95)';
    ctx.fillRect(legendLeft, legendTop, 8, 8);
    ctx.fillStyle = '#ddd';
    ctx.fillText('Baseline', legendLeft + 12, legendTop + 4);
    ctx.fillStyle = 'rgba(255,140,0,0.95)';
    ctx.fillRect(legendLeft + 60, legendTop, 8, 8);
    ctx.fillStyle = '#ddd';
    ctx.fillText('Calibrated', legendLeft + 72, legendTop + 4);
    ctx.textBaseline = 'alphabetic';
}
