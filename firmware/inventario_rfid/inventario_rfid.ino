/*
  Inventario RFID: ESP32 + lector RC522
  Lee etiquetas RFID y envía el UID a la API (POST /api/lecturas).

  Conexión RC522 -> ESP32 (SPI)
    SDA/SS -> GPIO 5
    SCK    -> GPIO 18
    MOSI   -> GPIO 23
    MISO   -> GPIO 19
    RST    -> GPIO 22
    3.3V   -> 3V3   (¡nunca a 5V!)
    GND    -> GND

  Librería: "MFRC522" (GithubCommunity) desde el gestor de librerías del Arduino IDE.
*/

#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <SPI.h>
#include <MFRC522.h>
#include "config.h"

const int PIN_SS  = 5;
const int PIN_RST = 22;
const int PIN_LED = 2;  // LED integrado de la placa

MFRC522 lector(PIN_SS, PIN_RST);

void parpadear(int veces, int duracionMs) {
  for (int i = 0; i < veces; i++) {
    digitalWrite(PIN_LED, HIGH);
    delay(duracionMs);
    digitalWrite(PIN_LED, LOW);
    delay(duracionMs);
  }
}

const unsigned long ESPERA_WIFI_MS = 15000;

// Intenta conectar durante 15 s como máximo, para no quedar trabado si no hay red.
// Devuelve true si hay conexión.
bool conectarWifi() {
  if (WiFi.status() == WL_CONNECTED) return true;
  Serial.printf("Conectando a %s", WIFI_SSID);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  unsigned long inicio = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - inicio < ESPERA_WIFI_MS) {
    delay(500);
    Serial.print(".");
  }
  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("\nSin WiFi. Se reintenta en la próxima lectura.");
    return false;
  }
  Serial.printf("\nWiFi conectado. IP: %s\n", WiFi.localIP().toString().c_str());
  return true;
}

// Arma el UID en hexadecimal, en mayúsculas y sin separadores: "04A1B2C3".
String leerUid() {
  String uid = "";
  for (byte i = 0; i < lector.uid.size; i++) {
    if (lector.uid.uidByte[i] < 0x10) uid += "0";
    uid += String(lector.uid.uidByte[i], HEX);
  }
  uid.toUpperCase();
  return uid;
}

// Envía el UID y devuelve el campo "resultado" de la respuesta, o "error".
String enviarLectura(const String& uid) {
  if (!conectarWifi()) return "error";

  WiFiClientSecure clienteSeguro;
  clienteSeguro.setInsecure();  // Demo: no valida el certificado del servidor.
  WiFiClient clienteSimple;

  HTTPClient http;
  String url = API_URL;
  bool ok = url.startsWith("https")
    ? http.begin(clienteSeguro, url)
    : http.begin(clienteSimple, url);
  if (!ok) return "error";

  http.setTimeout(60000);  // Render puede tardar ~50 s en despertar.
  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-API-Key", API_KEY);

  int codigo = http.POST("{\"uid\":\"" + uid + "\"}");
  String cuerpo = http.getString();
  http.end();

  if (codigo != 200) {
    Serial.printf("Error HTTP %d: %s\n", codigo, cuerpo.c_str());
    return "error";
  }

  // La respuesta es JSON; basta con encontrar el valor del campo "resultado".
  // Tolera espacios después de los dos puntos.
  int clave = cuerpo.indexOf("\"resultado\"");
  if (clave < 0) return "error";
  int dosPuntos = cuerpo.indexOf(':', clave);
  int abre = dosPuntos < 0 ? -1 : cuerpo.indexOf('"', dosPuntos);
  int cierra = abre < 0 ? -1 : cuerpo.indexOf('"', abre + 1);
  if (cierra < 0) return "error";
  return cuerpo.substring(abre + 1, cierra);
}

void setup() {
  Serial.begin(115200);
  pinMode(PIN_LED, OUTPUT);
  SPI.begin();
  lector.PCD_Init();
  conectarWifi();
  Serial.println("Listo. Acerca una etiqueta al lector.");
}

void loop() {
  if (!lector.PICC_IsNewCardPresent() || !lector.PICC_ReadCardSerial()) {
    delay(50);
    return;
  }

  String uid = leerUid();
  Serial.printf("Etiqueta %s -> ", uid.c_str());
  String resultado = enviarLectura(uid);
  Serial.println(resultado);

  if (resultado == "entrada" || resultado == "salida") {
    parpadear(1, 400);   // un parpadeo largo: se registró
  } else if (resultado != "ignorada") {
    parpadear(3, 120);   // tres cortos: sin stock, etiqueta nueva o error
  }

  lector.PICC_HaltA();
  lector.PCD_StopCrypto1();
}
