// Closed-loop ERG controller for InsideRide E-Motion rollers (FTMS).
//
// Uses SRAM-measured power as feedback. Each tick():
//   - computes error = target − measured
//   - skips if within deadband (avoids jitter at steady state)
//   - steps the internal setpoint by kp × error, clamped to ±maxStep
//   - clamps result to [minW, maxW]
//
// Caller drives the interval (every ~1.5 s). Free-ride segments
// (target == null) return null — caller should stop writing to the roller.

export function createErgController({
  minW = 50,
  maxW = 600,
  kp = 0.4,
  maxStep = 20,
  deadband = 5,
} = {}) {
  let setpoint = null;
  const clamp = (w) => Math.max(minW, Math.min(maxW, Math.round(w)));

  return {
    tick(measuredW, targetW) {
      if (targetW == null) return null;
      if (measuredW == null) { setpoint = clamp(targetW); return setpoint; }
      if (setpoint == null) setpoint = clamp(targetW);
      const error = targetW - measuredW;
      if (Math.abs(error) <= deadband) return setpoint;
      setpoint = clamp(setpoint + Math.max(-maxStep, Math.min(maxStep, kp * error)));
      return setpoint;
    },
    reset(targetW) {
      setpoint = targetW != null ? clamp(targetW) : null;
    },
    get setpoint() { return setpoint; },
  };
}
