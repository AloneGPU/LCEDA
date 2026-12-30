#include <Arduino.h>
#include "desk.h"
#if defined(TIDE_C3) || defined(TIDE_S3)
#include <Wire.h>
#include <SPI.h>
#ifdef TIDE_S3
constexpr int CS=10,DC=9,RST=13,BLK=8,PAD=14,ADDR=0x18,CLK_LCD=12,DATA_LCD=11;
#else
constexpr int CS=10,DC=3,RST=1,BLK=-1,PAD=0,ADDR=0x18,CLK_LCD=6,DATA_LCD=7;
#endif
const char *imuModel="NONE";
void command(uint8_t cmd,const uint8_t* data=nullptr,int count=0){
 digitalWrite(DC,LOW); SPI.transfer(cmd);digitalWrite(DC,HIGH);
 for(int i=0;i<count;i++)SPI.transfer(data[i]);
}
bool regWrite(int r,int v){
 Wire.beginTransmission(ADDR);Wire.write(r);Wire.write(v);return !Wire.endTransmission();
}
bool regRead(int r,uint8_t *p,int n){
 Wire.beginTransmission(ADDR); Wire.write(r);
 if(Wire.endTransmission(false)!=0||Wire.requestFrom(ADDR,n)!=n)return false;
 for(int i=0;i<n;i++)p[i]=Wire.read();return true;
}
bool initSensor(){
 uint8_t id=0;
 if(!regRead(0x0F,&id,1))return false;
 if(id==0x11)imuModel="SC7A20H";
 else if(id==0x33)imuModel="LIS3DH";
 else {imuModel="NONE";return false;}
 // Configure CTRL_REG4 (BDU=1, ±2g, HR=1) BEFORE CTRL_REG1 (100Hz ODR, XYZ enabled)
 return regWrite(0x23,0x88)&&regWrite(0x20,0x57);
}
bool sample(float &x,float &y,float &z){
 uint8_t d[6];if(!regRead(0xA8,d,6))return false;
 auto g=[&](int i){return ((int16_t)(d[i]|(d[i+1]<<8))>>4)*0.001f;};
 x=g(0);y=g(2);z=g(4);return true;
}
void displayInit(){
 pinMode(PAD,INPUT);pinMode(CS,OUTPUT);pinMode(DC,OUTPUT);pinMode(RST,OUTPUT);
 if(BLK>=0){pinMode(BLK,OUTPUT);digitalWrite(BLK,LOW);}
 digitalWrite(CS,HIGH);SPI.begin(CLK_LCD,-1,DATA_LCD,-1);
 digitalWrite(RST,LOW);delay(25);digitalWrite(RST,HIGH);delay(150);
 SPI.beginTransaction(SPISettings(20000000,MSBFIRST,SPI_MODE0));digitalWrite(CS,LOW);
 command(0x11);delay(130);uint8_t mode=0x55,orientation=0;
 command(0x3a,&mode,1);command(0x36,&orientation,1);command(0x21);command(0x13);command(0x29);
 digitalWrite(CS,HIGH);SPI.endTransaction();
#ifndef TIDE_S3
 if(BLK>=0)digitalWrite(BLK,HIGH);
#endif
}
void startDraw(){
 SPI.beginTransaction(SPISettings(20000000,MSBFIRST,SPI_MODE0));digitalWrite(CS,LOW);
 uint8_t col[]={0,0,0,239},row[]={0,0,0,239};command(0x2a,col,4);command(0x2b,row,4);command(0x2c);
}
#else
#include <M5Unified.h>
const char *imuModel="M5IMU";
bool sample(float &x,float &y,float &z){return M5.Imu.getAccel(&x,&y,&z);}
#endif
#include <Preferences.h>
Preferences store;
bool persisted=false;
bool imu=false,online=false,shaken=false,armed=true;
float gx,gy,bx,by,bz,gz;
uint32_t prev=0,retry=0,shockTime=0;
int strikes=0,failures=0,stableSamples=0;
void reconnect(){
#if defined(TIDE_C3) || defined(TIDE_S3)
 online=initSensor();
#else
 online=M5.Imu.isEnabled();
#endif
 imu=false;armed=true;stableSamples=failures=strikes=0;shaken=false;
 Desk::sensorLost=!online;
}
void motion(uint32_t now){
 if(!online){
   if(now-retry>=3000){retry=now;reconnect();prev=now;}
   return;
 }
 if(now-prev<10)return;
 prev=now;float x,y,z;
 if(!sample(x,y,z)||!isfinite(x)||!isfinite(y)||!isfinite(z)){
   stableSamples=0;
   if(++failures>=4){
    imu=online=false;retry=now;Desk::sensorLost=true;
    Serial.println("IMU offline, retry in 3s");
   }
   return;
 }
 failures=0;
 float sq=x*x+y*y+z*z;
 if(!imu){
   if(sq<.80f||sq>1.22f){stableSamples=0;return;}
   if(stableSamples&&(fabsf(x-bx)>.055f||fabsf(y-by)>.055f||fabsf(z-bz)>.055f))stableSamples=0;
   stableSamples++;
   bx=stableSamples==1?x:bx+(x-bx)/stableSamples;
   by=stableSamples==1?y:by+(y-by)/stableSamples;
   bz=stableSamples==1?z:bz+(z-bz)/stableSamples;
   if(stableSamples>=32){
     gx=bx;gy=by;gz=bz;imu=true;Desk::sensorLost=false;
     Serial.println("IMU ready");
   }
   return;
 }
 if(sq>1.94f||sq<.42f){
   if(armed&&now-shockTime>85){
    strikes=now-shockTime<530?strikes+1:1;shockTime=now;
    if(strikes>=2){shaken=true;strikes=0;}
   }
   armed=false;
 }else if(sq>.76f&&sq<1.31f)armed=true;
 gx+=.18f*(x-gx);gy+=.18f*(y-gy);gz+=.18f*(z-gz);
}
#ifdef TIDE_S3
// GPIO7, 100k:100k divider. Conservative load shedding, not cell protection.
// No VBUS sense on this revision. Keep USB and the battery sampler running.
static bool reserve=false;
static uint32_t lastBatterySample=0;
static unsigned batteryMv(){
 analogReadMilliVolts(7);
 unsigned sum=0;
 for(unsigned i=0;i<16;++i)sum+=analogReadMilliVolts(7);
 return (sum+4)/8;
}
static void pollBattery(uint32_t now,bool initial=false){
 static uint8_t low=0,good=0;
 if(!initial && uint32_t(now-lastBatterySample)<250)return;
 lastBatterySample=now;
 const unsigned mv=batteryMv();
 // An open or invalid ADC is not evidence that the cell has recovered.
 if(mv<1800 || mv>4500){low=good=0;return;}
 if(mv<=3450){good=0;if(low<4)++low;}
 else if(mv>=3650){low=0;if(good<20)++good;}
 else low=good=0;
 if(!reserve && (low>=4 || (initial && low) || mv<=3250)){
   reserve=true;
   digitalWrite(BLK,LOW);
 }else if(reserve && good>=20){
   reserve=false;
   digitalWrite(BLK,HIGH);
 }
}
#endif
template<int Port> void serialInput(Stream &io){
 static char buf[32];static unsigned n=0;static bool overflow=false;
 for(int i=0;i<64&&io.available();i++){
  int ch=io.read();
  if(ch<0)break;
  if(ch!='\n'&&ch!='\r'){
   if(n<sizeof buf-1)buf[n++]=char(ch);
   else overflow=true;
   continue;
  }
  if(overflow){
   io.println("Line too long");
   overflow=false;n=0;continue;
  }
  if(n){
   buf[n]=0;
   int sec=0;
   auto cmd=Desk::parseSerialCmd(buf,n,sec);
#ifdef TIDE_S3
   if(Desk::eqStr(buf,n,"BAT")){
    // R22/R23 = 100k/100k. Report the measured midpoint separately.
    const unsigned mv=batteryMv();
    io.printf("ADC7=%umV VBAT_EST=%umV RESERVE=%d (nominal divider, verify with meter)\n",(mv+1)/2,mv,int(reserve));
   }else if(Desk::eqStr(buf,n,"MIC")){
    unsigned lo=4095,hi=0;
    analogRead(6);
    const uint32_t start=micros();
    for(int k=0;k<128;k++){
      unsigned a=analogRead(6);
      if(a<lo)lo=a;
      if(a>hi)hi=a;
      delayMicroseconds(75);
    }
    io.printf("ADC6 min=%u max=%u pp=%u counts n=128 us=%u\n",lo,hi,hi-lo,unsigned(micros()-start));
   }else
#endif
   if(cmd==Desk::CMD_STATUS){
    io.printf("TIDE S3=%s IMU=%s CHIP=%s TIME=%d DONE=%u NVS=%d FLASH=%u PSRAM=%u\n",ESP.getChipModel(),imu?"OK":online?"CAL":"OFF",imuModel,Desk::d.synced,Desk::d.total,persisted,ESP.getFlashChipSize(),ESP.getPsramSize());
   }else if(cmd==Desk::CMD_CAL){
    reconnect();io.println("Keep still");
   }else if(cmd==Desk::CMD_TIME_OK){
    desk_sync(unsigned(sec));io.println("TIME OK");
   }else if(cmd==Desk::CMD_TIME_INVALID){
    io.println("Invalid time");
   }else if(cmd==Desk::CMD_UNKNOWN){
    io.println("Unknown command (use STATUS | CAL | TIME HH:MM:SS)");
   }
  }
  n=0;
 }
}
uint32_t savedCount=0;
void setup(){
 Serial.begin(115200);
#ifdef TIDE_S3
 Serial0.begin(115200,SERIAL_8N1,44,43);
 analogReadResolution(12);
 analogSetPinAttenuation(6,ADC_11db);
 analogSetPinAttenuation(7,ADC_11db);
#endif
#if defined(TIDE_C3) || defined(TIDE_S3)
 displayInit();Wire.begin(4,5,400000);Wire.setTimeOut(12);
#else
 auto cfg=M5.config();M5.begin(cfg);M5.Display.setRotation(1);M5.Display.fillScreen(0);
 M5.Display.setBrightness(110);
#endif
#ifdef TIDE_S3
 pollBattery(millis(),true);
 if(!reserve)digitalWrite(BLK,HIGH);
#endif
 persisted=store.begin("tidebot",false);
 if(persisted)desk_restore(store.getUInt("focus",0));
 Desk::saveFailed=!persisted;savedCount=desk_total();
 reconnect();
}
void loop(){
 static uint32_t last=0,lastSave=0;
 uint32_t now=millis();
 bool rawDown=false;
#if defined(TIDE_C3) || defined(TIDE_S3)
 rawDown=digitalRead(PAD);
#else
 M5.update();rawDown=M5.Touch.getDetail().isPressed();
#endif
 Desk::pollButton(now,rawDown);
 serialInput<0>(Serial);
#ifdef TIDE_S3
 serialInput<1>(Serial0);
 pollBattery(millis());
 if(reserve){delay(10);return;}
#endif
 now=millis();
 motion(now);
 if(now-last<33){delay(1);return;}
 last=now;
 float pitch=fabsf(by)>fabsf(bz)?gz-bz:gy-by;
 Pixel *pix=desk_frame(now,imu?int((bx-gx)*44):0,imu?int(pitch*44):0,rawDown?1:0,shaken,0);
 shaken=false;
 if(persisted&&savedCount!=desk_total()&&(!Desk::saveFailed||now-lastSave>=30000)){
   lastSave=now;
   Desk::saveFailed=store.putUInt("focus",desk_total())!=sizeof(uint32_t);
   if(!Desk::saveFailed)savedCount=desk_total();
 }
 static uint16_t row[240];
#if defined(TIDE_C3) || defined(TIDE_S3)
 startDraw();
#else
 M5.Display.startWrite();
#endif
 for(int j=0;j<120;j++){
  for(int i=0;i<120;i++)row[2*i]=row[2*i+1]=pix[j*120+i];
#if defined(TIDE_C3) || defined(TIDE_S3)
  SPI.writePixels(row,sizeof(row));SPI.writePixels(row,sizeof(row));
  if(j%12==11){uint32_t t=millis();motion(t);Desk::pollButton(t,digitalRead(PAD));}
#else
  M5.Display.pushImage((M5.Display.width()-240)/2,2*j,240,1,row);
  M5.Display.pushImage((M5.Display.width()-240)/2,2*j+1,240,1,row);
#endif
 }
#if defined(TIDE_C3) || defined(TIDE_S3)
 digitalWrite(CS,HIGH);SPI.endTransaction();
#else
 M5.Display.endWrite();
#endif
}
