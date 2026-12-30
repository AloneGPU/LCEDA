#pragma once
#include "pet.h"
// All elapsed times use unsigned monotonic milliseconds. Wall-clock sync never changes a timer.
namespace Desk {
using Ms=unsigned int;
enum Page { BUDDY, CLOCK, FOCUS, WATCH };
enum Event { TAP=1, NEXT, HOLD };
struct State {
  Ms last=0, wall=0, elapsed=0, watch=0, total=0;
  bool synced=false,running=false,rest=false,timing=false,ready=false;
  int page=BUDDY,alarm=0;
  Ms duration() const {return rest?300000u:1500000u;}
  void tick(Ms now){
    Ms dt=ready?now-last:0;last=now;ready=true;
    if(synced)wall=(wall+dt%86400000u)%86400000u;
    if(timing)watch=(watch+dt%86400000u)%86400000u;
    if(!running)return;
    if(dt<duration()-elapsed){elapsed+=dt;return;}
    running=false;elapsed=0;alarm=rest?2:1;page=FOCUS;
    if(!rest&&total<999999)total++;
    rest=!rest;
  }
  void action(int e){
    if(alarm){alarm=0;return;}
    if(e==NEXT){page=(page+1)%4;return;}
    if(page==FOCUS){
      if(e==TAP)running=!running;
      if(e==HOLD&&!running){elapsed=0;rest=false;}
    }
    if(page==WATCH){
      if(e==TAP)timing=!timing;
      if(e==HOLD&&!timing)watch=0;
    }
  }
};
static State d;
struct Button {
  bool raw=false,stable=false,pending=false,held=false,enabled=false;
  Ms changed=0,pressed=0,released=0;
  int update(Ms t,bool down){
    if(down!=raw){raw=down;changed=t;}
    if(!enabled){if(!raw&&t-changed>=100)enabled=true;return 0;}
    if(raw!=stable&&t-changed>=25){
      stable=raw;
      if(stable){pressed=t;held=false;}
      else if(!held){
        if(pending){pending=false;return NEXT;}
        pending=true;released=t;
      }
    }
    if(stable&&!held&&t-pressed>=1600){held=true;pending=false;return HOLD;}
    if(pending&&!raw&&!stable&&t-released>=330){pending=false;return TAP;}
    return 0;
  }
};
static Button key;
static bool sensorLost=false,saveFailed=false,pollingActive=false;
static int evQueue[8];
static unsigned evHead=0,evTail=0;
static void pushEvent(int e){
  if(!e)return;
  unsigned next=(evTail+1)&7u;
  if(next!=evHead){evQueue[evTail]=e;evTail=next;}
}
static int popEvent(){
  if(evHead==evTail)return 0;
  int e=evQueue[evHead];evHead=(evHead+1)&7u;return e;
}
static void clearEvents(){evHead=evTail=0;}
static void pollButton(Ms now,bool down){
  pollingActive=true;
  int e=key.update(now,down);
  if(e)pushEvent(e);
}
enum SerialCmd { CMD_NONE=0, CMD_STATUS, CMD_CAL, CMD_TIME_OK, CMD_TIME_INVALID, CMD_UNKNOWN };
static bool eqStr(const char *a,unsigned len,const char *b){
  unsigned i=0;
  while(i<len&&b[i]&&a[i]==b[i])i++;
  return i==len&&b[i]=='\0';
}
static SerialCmd parseSerialCmd(const char *buf,unsigned len,int &outSec){
  outSec=0;
  if(len==0)return CMD_NONE;
  if(eqStr(buf,len,"STATUS"))return CMD_STATUS;
  if(eqStr(buf,len,"CAL"))return CMD_CAL;
  bool isTime=(len>=4&&buf[0]=='T'&&buf[1]=='I'&&buf[2]=='M'&&buf[3]=='E'&&(len==4||buf[4]==' '));
  if(isTime){
    if(len!=13||buf[4]!=' '||buf[7]!=':'||buf[10]!=':')return CMD_TIME_INVALID;
    for(unsigned j=5;j<13;j++)if(j!=7&&j!=10&&(buf[j]<'0'||buf[j]>'9'))return CMD_TIME_INVALID;
    int h=(buf[5]-'0')*10+(buf[6]-'0');
    int m=(buf[8]-'0')*10+(buf[9]-'0');
    int s=(buf[11]-'0')*10+(buf[12]-'0');
    if(h>=24||m>=60||s>=60)return CMD_TIME_INVALID;
    outSec=h*3600+m*60+s;
    return CMD_TIME_OK;
  }
  return CMD_UNKNOWN;
}
// Compact 3x5 font. Each row is a 3-bit mask.
static unsigned glyph(char c){
  static const unsigned digits[]={075557,022222,071747,071717,055711,074717,074757,071111,075757,075717};
  if(c>='0'&&c<='9')return digits[c-'0'];
  switch(c){
    case 'A':return 025755;case 'B':return 065656;case 'C':return 074447;
    case 'D':return 065556;case 'E':return 074647;case 'F':return 074644;
    case 'G':return 074557;case 'H':return 055755;case 'I':return 072227;
    case 'J':return 011152;case 'K':return 055655;case 'L':return 044447;
    case 'M':return 057755;case 'N':return 057775;case 'O':return 075557;
    case 'P':return 075744;case 'R':return 075765;case 'S':return 074717;
    case 'T':return 072222;case 'U':return 055557;case 'V':return 055552;
    case 'W':return 055775;case 'Y':return 055722;
    case ':':return 002020;case '-':return 000700;case '!':return 022202;
    default:return 0;
  }
}
static void label(const char *s,int y,int scale,int color){
  int len=0;while(s[len])len++;
  int x=60-(len*4-1)*scale/2;
  for(;*s;s++,x+=4*scale){
    unsigned bits=glyph(*s);
    for(int n=0;n<15;n++)if(bits&(1u<<(14-n)))box(x+n%3*scale,y+n/3*scale,scale,scale,color);
  }
}
static void pairDigits(char *s,Ms v){s[0]='0'+v/10%10;s[1]='0'+v%10;}
static void overlay(){
  const int mint=0x74ffe1,cream=0xf0fff3,coral=0xff967a,blue=0x142d46;
  if(d.page!=BUDDY){
    const bool watch=d.page==WATCH,clockPage=d.page==CLOCK;
    int accent=watch?0xffcc77:d.rest&&!clockPage?coral:mint;
    pill(5,10,110,100,12,blue);
    label(clockPage?"CLOCK":watch?"STOPWATCH":d.alarm==1?"GOOD JOB":d.alarm==2?"REST DONE":d.rest?"BREAK":"FOCUS",19,2,accent);
    Ms seconds=clockPage?d.wall/1000:watch?d.watch/1000:(d.duration()-d.elapsed+999)/1000;
    char t[]="00:00:00";
    pairDigits(t,seconds/3600);pairDigits(t+3,seconds/60%60);pairDigits(t+6,seconds%60);
    if(clockPage&&!d.synced){label("--:--",42,5,cream);label("USB SYNC",82,2,coral);}
    else if(clockPage||watch){
      label(t,45,3,cream);
      label(clockPage?"LOCAL":d.timing?"RUN":d.watch?"PAUSED":"START",82,2,accent);
    }else{
      label(d.alarm?"00:00":t+3,38,5,cream);
      box(16,70,88,3,0x36546a);box(16,70,d.alarm?88:int(88*d.elapsed/d.duration()),3,accent);
      label(d.alarm?"TAP OK":d.running?"RUN":d.elapsed?"PAUSED":"START",79,2,accent);
      char count[]="DONE 000000";Ms n=d.total;
      for(int i=10;i>=5;i--){count[i]='0'+n%10;n/=10;}
      label(count,97,1,cream);
    }
  }
  if(d.running&&d.page!=FOCUS){box(16,112,88,2,blue);box(16,112,1+87*d.elapsed/d.duration(),2,d.rest?coral:mint);}
  if(d.timing&&d.page!=WATCH)disk(104,12,2,0xffcc77);
  if(sensorLost||saveFailed)label(saveFailed?"SAVE !":"IMU !",3,1,coral);
}
}
extern "C" void desk_sync(unsigned int seconds){
  if(seconds<86400){Desk::d.wall=seconds*1000;Desk::d.synced=true;}
}
extern "C" int desk_status(){
  auto &s=Desk::d;return s.page+4*s.running+8*s.rest+16*s.timing+32*s.alarm;
}
extern "C" unsigned int desk_total(){return Desk::d.total;}
extern "C" void desk_restore(unsigned int n){if(n<=999999)Desk::d.total=n;}
extern "C" void desk_action(int e){Desk::d.action(e);}
extern "C" void desk_poll_button(unsigned int now,int down){
  Desk::pollButton(now,down!=0);
}
extern "C" Pixel *desk_frame(unsigned int now,int x,int y,int down,int shake,int nap){
  using namespace Desk;
  int oldAlarm=d.alarm;
  d.tick(now);
  if(!pollingActive){
    int e=key.update(now,down!=0);
    if(e)pushEvent(e);
  }
  if(!oldAlarm&&d.alarm){
    key=Button{};key.changed=now;clearEvents();
  }else{
    int e;
    while((e=popEvent())!=0){
      d.action(e);
      if(d.alarm)break;
    }
  }
  auto p=step(x,y,down,shake,nap);
  overlay();return p;
}
