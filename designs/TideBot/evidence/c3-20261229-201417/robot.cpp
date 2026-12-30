#include <Arduino.h>
#include "pet.h"
#ifdef TIDE_C3
#include <Wire.h>
#include <SPI.h>
constexpr int CS=10,DC=3,RST=1,PAD=0,ADDR=0x18;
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
 return regRead(15,&id,1)&&id==0x33&&regWrite(0x23,0x88)&&regWrite(0x20,0x57);
}
bool sample(float &x,float &y,float &z){
 uint8_t d[6];if(!regRead(0xA8,d,6))return false;
 auto g=[&](int i){return ((int16_t)(d[i]|(d[i+1]<<8))>>4)*0.001f;};
 x=g(0);y=g(2);z=g(4);return true;
}
void displayInit(){
 pinMode(PAD,INPUT);pinMode(CS,OUTPUT);pinMode(DC,OUTPUT);pinMode(RST,OUTPUT);
 digitalWrite(CS,HIGH);SPI.begin(6,-1,7,-1);
 digitalWrite(RST,LOW);delay(25);digitalWrite(RST,HIGH);delay(150);
 SPI.beginTransaction(SPISettings(20000000,MSBFIRST,SPI_MODE0));digitalWrite(CS,LOW);
 command(0x11);delay(130);uint8_t mode=0x55,orientation=0;
 command(0x3a,&mode,1);command(0x36,&orientation,1);command(0x21);command(0x13);command(0x29);
 digitalWrite(CS,HIGH);SPI.endTransaction();
}
void startDraw(){
 SPI.beginTransaction(SPISettings(20000000,MSBFIRST,SPI_MODE0));digitalWrite(CS,LOW);
 uint8_t col[]={0,0,0,239},row[]={0,0,0,239};command(0x2a,col,4);command(0x2b,row,4);command(0x2c);
}
#else
#include <M5Unified.h>
bool sample(float &x,float &y,float &z){return M5.Imu.getAccel(&x,&y,&z);}
#endif
bool imu;
float gx,gy,bx,by,bz,gz;
void setup(){
 Serial.begin(115200);
#ifdef TIDE_C3
 displayInit();Wire.begin(4,5,400000);Wire.setTimeOut(12);imu=initSensor();
#else
 auto cfg=M5.config();M5.begin(cfg);M5.Display.setRotation(1);M5.Display.fillScreen(0);
 M5.Display.setBrightness(110);imu=M5.Imu.isEnabled();
#endif
 delay(100);
 if(imu){
   int n=0;
   for(int i=0;i<40;i++){
     float x,y,z;
     if(sample(x,y,z)){
       float sq=x*x+y*y+z*z;
       if(sq>.80f&&sq<1.22f){bx+=x;by+=y;bz+=z;n++;}
     }
     delay(12);
   }
   imu=n>=24;
   if(imu){gx=bx/=n;gy=by/=n;gz=bz/=n;}
   else Serial.println("Check IMU and reboot while stationary");
 }
 Serial.println(imu?"IMU OK":"IMU unavailable: touch only");
}
void loop(){
 static uint32_t last=0,shockTime=0,prev=0;
 static int strikes=0;
 static bool shaken=false,pressed=false,armed=true;
#ifdef TIDE_C3
 pressed|=digitalRead(PAD);
#else
 M5.update();pressed|=M5.Touch.getDetail().isPressed();
#endif
 uint32_t now=millis();float x,y,z;
 if(imu&&now-prev>=10){
   prev=now;
   if(sample(x,y,z)){
    float sq=x*x+y*y+z*z;
    if(sq>1.94f||sq<0.42f){
      if(armed&&now-shockTime>85){
       strikes=now-shockTime<530?strikes+1:1;shockTime=now;
       if(strikes>=2){shaken=true;strikes=0;}
      }
      armed=false;
    }else if(sq>0.76f&&sq<1.31f)armed=true;
    gx+=.18f*(x-gx);gy+=.18f*(y-gy);gz+=.18f*(z-gz);
   }
 }
 if(now-last<33){delay(1);return;}
 last=now;
 float pitch=fabsf(by)>fabsf(bz)?gz-bz:gy-by;
 Pixel *pix=step(imu?int((bx-gx)*44):0,imu?int(pitch*44):0,pressed,shaken,0);
 static int prevMood=-1;
 if(prevMood!=mood()){prevMood=mood();Serial.printf("mood=%d ax=%.2f ay=%.2f\n",prevMood,gx,gy);}
 shaken=pressed=false;
 static uint16_t row[240];
#ifdef TIDE_C3
 startDraw();
#else
 M5.Display.startWrite();
#endif
 for(int j=0;j<120;j++){
  for(int i=0;i<120;i++)row[2*i]=row[2*i+1]=pix[j*120+i];
#ifdef TIDE_C3
  SPI.writePixels(row,sizeof(row));SPI.writePixels(row,sizeof(row));
#else
  M5.Display.pushImage((M5.Display.width()-240)/2,2*j,240,1,row);
  M5.Display.pushImage((M5.Display.width()-240)/2,2*j+1,240,1,row);
#endif
 }
#ifdef TIDE_C3
 digitalWrite(CS,HIGH);SPI.endTransaction();
#else
 M5.Display.endWrite();
#endif
}
