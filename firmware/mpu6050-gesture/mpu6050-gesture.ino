#include <Wire.h>
#include <math.h>

const uint8_t MPU_ADDR_PRIMARY = 0x68;
const uint8_t MPU_ADDR_ALT = 0x69;
const uint8_t REG_PWR_MGMT_1 = 0x6B;
const uint8_t REG_ACCEL_XOUT_H = 0x3B;

const unsigned long SAMPLE_INTERVAL_MS = 30;
const unsigned long REPROBE_INTERVAL_MS = 1000;
const float COMPLEMENTARY_ALPHA = 0.96f;
const float RAD_TO_DEG_F = 57.2957795f;

uint8_t activeAddr = 0;
bool sensorReady = false;
float pitchDeg = 0.0f;
float rollDeg = 0.0f;
bool filterSeeded = false;

unsigned long lastSampleMs = 0;
unsigned long lastProbeMs = 0;

bool probeAndWakeMpu(uint8_t addr) {
#if defined(WIRE_HAS_TIMEOUT)
  Wire.clearWireTimeoutFlag();
#endif
  Wire.beginTransmission(addr);
  Wire.write(REG_PWR_MGMT_1);
  Wire.write(0x00); // Wake MPU6050 from sleep mode
  if (Wire.endTransmission(true) != 0) {
    return false;
  }

  delay(15);
  Wire.beginTransmission(addr);
  Wire.write(REG_ACCEL_XOUT_H);
  if (Wire.endTransmission(true) != 0) {
    return false;
  }
  uint8_t count = Wire.requestFrom(addr, (uint8_t)14, (uint8_t)true);
  if (count != 14) {
    return false;
  }
  for (uint8_t i = 0; i < 14; i++) {
    (void)Wire.read();
  }
  return true;
}

bool detectMpu() {
  if (probeAndWakeMpu(MPU_ADDR_PRIMARY)) {
    activeAddr = MPU_ADDR_PRIMARY;
    return true;
  }
  if (probeAndWakeMpu(MPU_ADDR_ALT)) {
    activeAddr = MPU_ADDR_ALT;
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

int16_t readInt16() {
  uint8_t hi = Wire.read();
  uint8_t lo = Wire.read();
  return (int16_t)(((uint16_t)hi << 8) | lo);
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

  Wire.beginTransmission(activeAddr);
  Wire.write(REG_ACCEL_XOUT_H);
  if (Wire.endTransmission(true) != 0) {
    sensorReady = false;
    lastProbeMs = now;
    emitNoMpuDiagnostic();
    return;
  }

  uint8_t received = Wire.requestFrom(activeAddr, (uint8_t)14, (uint8_t)true);
  if (received != 14) {
    sensorReady = false;
    lastProbeMs = now;
    emitNoMpuDiagnostic();
    return;
  }

  int16_t axRaw = readInt16();
  int16_t ayRaw = readInt16();
  int16_t azRaw = readInt16();
  (void)readInt16(); // temperature register unused
  int16_t gxRaw = readInt16();
  int16_t gyRaw = readInt16();
  int16_t gzRaw = readInt16();

  float ax = axRaw / 16384.0f;
  float ay = ayRaw / 16384.0f;
  float az = azRaw / 16384.0f;
  float gx = gxRaw / 131.0f;
  float gy = gyRaw / 131.0f;
  float gz = gzRaw / 131.0f;

  float accelPitch = atan2f(-ax, sqrtf(ay * ay + az * az)) * RAD_TO_DEG_F;
  float accelRoll = atan2f(ay, az) * RAD_TO_DEG_F;

  if (!filterSeeded) {
    pitchDeg = accelPitch;
    rollDeg = accelRoll;
    filterSeeded = true;
  } else {
    pitchDeg = COMPLEMENTARY_ALPHA * (pitchDeg + gy * dt) + (1.0f - COMPLEMENTARY_ALPHA) * accelPitch;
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
  Serial.print(ax, 3);
  Serial.print(F(",\"ay\":"));
  Serial.print(ay, 3);
  Serial.print(F(",\"az\":"));
  Serial.print(az, 3);
  Serial.print(F(",\"gx\":"));
  Serial.print(gx, 2);
  Serial.print(F(",\"gy\":"));
  Serial.print(gy, 2);
  Serial.print(F(",\"gz\":"));
  Serial.print(gz, 2);
  Serial.println(F("}"));
}
