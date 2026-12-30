#pragma once
// Tide • shared, dependency-free RGB565 renderer. The same state machine runs on both chips and in the browser.
typedef unsigned short Pixel;
static Pixel frame[120*120];
static int gazeX,gazeY,pose,age,clockTick,lean,tip;

static bool wasDown;
static int ticksDown;
enum { CALM, PET, LOVE, SURPRISE, SLEEP, LEAN };
static int limit(int x,int a,int b){return x<a?a:x>b?b:x;}
static int tri(int t,int n){int k=t%(2*n);return k>n?2*n-k:k;}
static Pixel rgb(int col){return ((col>>8)&0xf800)|((col>>5)&0x7e0)|((col>>3)&31);}
static void box(int x,int y,int w,int h,int col){
  Pixel c=rgb(col);int right=limit(x+w,0,120),bottom=limit(y+h,0,120);
  for(int j=limit(y,0,120);j<bottom;j++)for(int i=limit(x,0,120);i<right;i++)frame[j*120+i]=c;
}
static void disk(int x,int y,int r,int color){
  for(int i=-r,w=0;i<=r;i++){
    while((w+1)*(w+1)+i*i<=r*r)w++;
    while(w*w+i*i>r*r)w--;
    box(x-w,y+i,2*w+1,1,color);
  }
}
static void pill(int x,int y,int w,int h,int r,int c){
  box(x+r,y,w-2*r,h,c);box(x,y+r,w,h-2*r,c);
  for(int i=0;i<2;i++)for(int j=0;j<2;j++)disk(i?x+r:x+w-1-r,j?y+r:y+h-1-r,r,c);
}
static void heart(int x,int y,int c){
  disk(x-2,y,2,c);disk(x+2,y,2,c);
  for(int i=0;i<5;i++)box(x-4+i,y+i,9-2*i,1,c);
}
static void star(int x,int y,int r,int c){
  box(x-r,y,2*r+1,1,c);box(x,y-r,1,2*r+1,c);box(x-1,y-1,3,3,c);
}
static void drawPet(){
  int t=clockTick,bob=tri(t/5,6)-3;
  bool sleep=pose==SLEEP,happy=pose==PET||pose==LOVE,shock=pose==SURPRISE;
  int x=60+lean/4+(shock?(tri(age,4)-2):0),y=57+bob+(sleep?7:0)-(happy?2:0)+tip/8;
  for(int j=0;j<120;j++)box(0,j,120,1,((6+j/18)<<16)|((17+j/4)<<8)|(38+j/3));
  for(int i=0;i<15;i++){
    int u=(i*37+7)%120,v=115-(i*31+t/(4+i%6))%116;
    if(i%4==0){disk(u,v,2,0x20607a);disk(u,v,1,0x102944);}
    else box(u,v,1,1,0x61b6c5);
  }
  for(int i=0;i<120;i++){
    int w=106+tri(i+t/2,14)/3+lean*(i-60)/160;
    box(i,w,1,125-w,0x11546a);box(i,w,1,1,0x21849a);
    int k=111+tri(i+32-t%30,18)/3;box(i,k,1,125-k,0x117989);
  }
  for(int side=-1;side<=1;side+=2){
    int a=x+side*39,b=y-1+side*lean/7;
    for(int i=0;i<3;i++){
      int ny=b+(i-1)*10, nx=a+side*(i==1?6:3);
      disk(nx,ny,5,0xd85069);disk(nx,ny-1,4,0xff9279);
      box(side<0?nx:a-4,ny-2,10,5,0xff9279);
      box(nx-1,ny-3,3,2,0xffd5aa);
    }
    disk(x+side*18,y+32+(happy?-4:0),8,0x47aebe);
    disk(x+side*18,y+30+(happy?-4:0),7,0xb7f4de);
  }
  pill(x-19,y+16,38,26,11,0x64c4c3);
  pill(x-16,y+19,32,21,9,0xe6fff1);
  heart(x,y+31,happy?0xff5579:0xf48b79);
  box(x-1,y-34,3,10,0x7cd9d0);disk(x,y-34,5,0x3e737f);
  disk(x,y-35,4,sleep?0x757aff:0xffbc63);box(x-1,y-37,2,2,0xfff4cc);
  pill(x-39,y-26,78,54,20,0x3c98aa);
  pill(x-39,y-28,78,53,20,0xabe6da);
  pill(x-37,y-28,74,48,19,0xf0fff3);
  pill(x-34,y-22,68,43,16,0x5997a5);
  pill(x-34,y-20,68,41,16,0x0a1c32);
  pill(x-21,y-18,36,2,0,0x163852);
  int ex=x+gazeX/4,ey=y+gazeY/5;
  for(int s=-1;s<=1;s+=2){
    int a=ex+s*15,b=ey+s*lean/8;
    pill(x+s*24-4,y+8,8,3,1,0xf28088);
    if(sleep||(!happy&&!shock&&t%116<4))pill(a-5,b,11,2,1,0x8ce8d5);
    else if(happy){
      for(int i=-5;i<=5;i++)box(a+i,b-3+i*i/5,2,3,0x67ffdc);
    }else{
      pill(a-4,b-7,9,shock?16:14,4,shock?0xffda84:0x6dffe0);
      box(a-2,b-5,3,4,0xf7fff5);
    }
  }
  if(shock||sleep)disk(ex,ey+8,sleep?2:4,0xffac8c);
  else {box(ex-3,ey+8,7,2,0x80ead2);box(ex-4,ey+6,2,3,0x80ead2);box(ex+3,ey+6,2,3,0x80ead2);}
  if(happy)for(int i=0;i<3;i++)heart(20+i*39+tri(t/3+i,4),24-(t/2+9*i)%25,0xff8196);
  if(shock){star(16,21,4,0xffda84);star(102,14,5,0xffda84);}
  if(sleep)for(int i=0;i<2;i++){
    int a=86+i*10,b=23-i*9-tri(t/5,3);box(a,b,7,2,0x9ee6fc);box(a,b+6,7,2,0x9ee6fc);
    for(int j=1;j<6;j++)box(a+6-j,b+j,2,1,0x9ee6fc);
  }
}
// Nominal cadence 30 Hz. Inputs are tilt in [-32,32] and real events from each adapter.
extern "C" Pixel* step(int tx,int ty,int touch,int shake,int nap){
  clockTick=(clockTick+1)%1000000;age++;
  lean=(lean*2+limit(tx,-32,32))/3;tip=(tip*2+limit(ty,-32,32))/3;
  int act=pose;
  if(shake)act=SURPRISE;
  else if(nap)act=SLEEP;
  else if(touch)act=++ticksDown>=18?LOVE:PET;
  else if(wasDown)act=pose==LOVE?LOVE:PET;
  else if(pose==SURPRISE&&age<36){}
  else if((pose==PET||pose==LOVE)&&age<42){}
  else if(lean>8||lean< -8||tip>8||tip< -8)act=LEAN;
  else if(pose==SLEEP||((pose==CALM)&&age>1350))act=SLEEP;
  else act=CALM;
  if(act!=pose||shake||touch||wasDown)age=0;
  pose=act;wasDown=touch;if(!touch)ticksDown=0;
  gazeX=(pose==CALM?(tri(clockTick/4,22)-11):lean);gazeY=tip;
  drawPet();return frame;
}
extern "C" int mood(){return pose;}
