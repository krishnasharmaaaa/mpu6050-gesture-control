#include <Wire.h>
#include <math.h>

const uint8_t MPU_ADDR_PRIMARY = 0x68;
const uint8_t MPU_ADDR_ALT = 0x69;
const uint8_t REG_CONFIG = 0x1A;
const uint8_t REG_GYRO_CONFIG = 0x1B;
const uint8_t REG_ACCEL_CONFIG = 0x1C;
const uint8_t REG_ACCEL_XOUT_H = 0x3B;
const uint8_t REG_PWR_MGMT_1 = 0x6B;

const unsigned long SAMPLE_INTERVAL_MS = 20; // 50 Hz
const unsigned long REPROBE_INTERVAL_MS = 1000;
const float COMPLEMENTARY_ALPHA = 0.90f;
const float RAD_TO_DEG_F = 57.2957795f;
const uint8_t GYRO_CAL_SAMPLES = 25;

uint8_t activeAddr = 0;
bool sensorReady = false;
float pitchDeg = 0.0f;
float rollDeg = 0.0f;
float gxBias = 0.0f;
float gyBias = 0.0f;
float gzBias = 0.0f;
bool filterSeeded = false;

unsigned long lastSampleMs = 0;
unsigned long lastProbeMs = 0;

int16_t readInt16() {
  uint8_t hi = Wire.read();
  uint8_t lo = Wire.read();
  return (int16_t)(((uint16_t)hi << 8) | lo);
}

bool writeReg(uint8_t addr, uint8_t reg, uint8_t val) {
  Wire.beginTransmission(addr);
  Wire.write(reg);
  Wire.write(val);
  return Wire.endTransmission(true) == 0;
}

bool readMpuBurst(uint8_t addr, int16_t &ax, int16_t &ay, int16_t &az, int16_t &gx, int16_t &gy, int16_t &gz) {
  Wire.beginTransmission(addr);
  Wire.write(REG_ACCEL_XOUT_H);
  if (Wire.endTransmission(true) != 0) {
    return false;
  }
  if (Wire.requestFrom(addr, (uint8_t)14, (uint8_t)true) != 14) {
    return false;
  }
  ax = readInt16();
  ay = readInt16();
  az = readInt16();
  (void)readInt16(); // temperature unused
  gx = readInt16();
  gy = readInt16();
  gz = readInt16();
  return true;
}

bool probeAndConfigureMpu(uint8_t addr) {
#if defined(WIRE_HAS_TIMEOUT)
  Wire.clearWireTimeoutFlag();
#endif
  // Wake and select X-gyro PLL clock for stability
  if (!writeReg(addr, REG_PWR_MGMT_1, 0x01)) {
    return false;
  }
  delay(20);

  // 44 Hz hardware Digital Low-Pass Filter, +-250 deg/s gyro, +-2g accel
  if (!writeReg(addr, REG_CONFIG, 0x03)) return false;
  if (!writeReg(addr, REG_GYRO_CONFIG, 0x00)) return false;
  if (!writeReg(addr, REG_ACCEL_CONFIG, 0x00)) return false;

  long sumGx = 0, sumGy = 0, sumGz = 0;
  uint8_t valid = 0;
  int16_t ax, ay, az, gx, gy, gz;
  for (uint8_t i = 0; i < GYRO_CAL_SAMPLES; i++) {
    if (readMpuBurst(addr, ax, ay, az, gx, gy, gz)) {
      sumGx += gx;
      sumGy += gy;
      sumGz += gz;
      valid++;
    }
    delay(8);
  }
  if (valid < 10) {
    return false;
  }

  gxBias = (sumGx / (float)valid) / 131.0f;
  gyBias = (sumGy / (float)valid) / 131.0f;
  gzBias = (sumGz / (float)valid) / 131.0f;
  return true;
}

bool detectMpu() {
  if (probeAndConfigureMpu(MPU_ADDR_PRIMARY)) {
    activeAddr = MPU_ADDR_PRIMARY;
    lastSampleMs = millis();
    return true;
  }
  if (probeAndConfigureMpu(MPU_ADDR_ALT)) {
    activeAddr = MPU_ADDR_ALT;
    lastSampleMs = millis();
    return true;
  }
  activeAddr = 0;
  return false;
}

void emitNoMpuDiagnostic() {
#if defined(WIRE_HAS_TIMEOUT)
  Wire.clearWireTimeoutFlag();
#endif
  uint8_t foundCount = 0;
  bool timedOut = false;

  Serial.print(F("{\"ok\":false,\"err\":\"NO_MPU6050 ("));
  for (uint8_t addr = 0x08; addr <= 0x77; addr++) {
    Wire.beginTransmission(addr);
    uint8_t err = Wire.endTransmission(true);
#if defined(WIRE_HAS_TIMEOUT)
    if (Wire.getWireTimeoutFlag()) {
      Wire.clearWireTimeoutFlag();
      timedOut = true;
      break;
    }
#endif
    if (err == 0) {
      if (foundCount == 0) {
        Serial.print(F("I2C:"));
      } else {
        Serial.print(F(","));
      }
      Serial.print(F("0x"));
      if (addr < 16) Serial.print('0');
      Serial.print(addr, HEX);
      foundCount++;
    }
  }
  if (timedOut) {
    Serial.print(F("I2C_BUS_TIMEOUT"));
  } else if (foundCount == 0) {
    Serial.print(F("no I2C devices"));
  }
  Serial.println(F(")\"}"));
}

void setup() {
  pinMode(LED_BUILTIN, OUTPUT);
  digitalWrite(LED_BUILTIN, LOW);

  Serial.begin(115200);
  Wire.begin();
  Wire.setClock(100000UL);
#if defined(WIRE_HAS_TIMEOUT)
  Wire.setWireTimeout(3000, true);
#endif

  sensorReady = detectMpu();
  lastSampleMs = millis();
  lastProbeMs = millis();
}

void loop() {
  unsigned long now = millis();

  if (!sensorReady) {
    digitalWrite(LED_BUILTIN, LOW);
    if (now - lastProbeMs >= REPROBE_INTERVAL_MS) {
      lastProbeMs = now;
      sensorReady = detectMpu();
      filterSeeded = false;
      if (!sensorReady) {
        emitNoMpuDiagnostic();
      }
    }
    return;
  }

  if (now - lastSampleMs < SAMPLE_INTERVAL_MS) {
    return;
  }

  float dt = (now - lastSampleMs) / 1000.0f;
  lastSampleMs = now;
  if (dt < 0.001f) dt = 0.001f;
  if (dt > 0.1f) dt = 0.1f;

  int16_t axRaw, ayRaw, azRaw, gxRaw, gyRaw, gzRaw;
  if (!readMpuBurst(activeAddr, axRaw, ayRaw, azRaw, gxRaw, gyRaw, gzRaw)) {
    sensorReady = false;
    lastProbeMs = now;
    emitNoMpuDiagnostic();
    return;
  }

  float ax = axRaw / 16384.0f;
  float ay = ayRaw / 16384.0f;
  float az = azRaw / 16384.0f;
  float gxRawDeg = gxRaw / 131.0f;
  float gyRawDeg = gyRaw / 131.0f;
  float gzRawDeg = gzRaw / 131.0f;

  float gx = gxRawDeg - gxBias;
  float gy = gyRawDeg - gyBias;
  float gz = gzRawDeg - gzBias;

  // Gentle online bias tracking when sensor is stationary
  if (fabsf(gx) < 2.5f && fabsf(gy) < 2.5f && fabsf(gz) < 2.5f) {
    gxBias = 0.995f * gxBias + 0.005f * gxRawDeg;
    gyBias = 0.995f * gyBias + 0.005f * gyRawDeg;
    gzBias = 0.995f * gzBias + 0.005f * gzRawDeg;
  }

  float accelPitch = atan2f(-ax, sqrtf(ay * ay + az * az)) * RAD_TO_DEG_F;
  float accelRoll = atan2f(ay, sqrtf(ax * ax + az * az)) * RAD_TO_DEG_F;

  if (!filterSeeded) {
    pitchDeg = accelPitch;
    rollDeg = accelRoll;
    filterSeeded = true;
  } else {
    pitchDeg = COMPLEMENTARY_ALPHA * (pitchDeg - gy * dt) + (1.0f - COMPLEMENTARY_ALPHA) * accelPitch;
    rollDeg = COMPLEMENTARY_ALPHA * (rollDeg + gx * dt) + (1.0f - COMPLEMENTARY_ALPHA) * accelRoll;
  }

  digitalWrite(LED_BUILTIN, HIGH);

  Serial.print(F("{\"ok\":true,\"addr\":\"0x"));
  Serial.print(activeAddr, HEX);
  Serial.print(F("\",\"pitch\":"));
  Serial.print(pitchDeg, 2);
  Serial.print(F(",\"roll\":"));
  Serial.print(rollDeg, 2);
  Serial.print(F(",\"ax\":"));
  Serial.print(ax, 2);
  Serial.print(F(",\"ay\":"));
  Serial.print(ay, 2);
  Serial.print(F(",\"az\":"));
  Serial.print(az, 2);
  Serial.print(F(",\"gx\":"));
  Serial.print(gx, 1);
  Serial.print(F(",\"gy\":"));
  Serial.print(gy, 1);
  Serial.print(F(",\"gz\":"));
  Serial.print(gz, 1);
  Serial.println(F("}"));
}
