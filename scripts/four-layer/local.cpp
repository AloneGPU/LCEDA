// Local four-layer escape and signal router. Units: mm, input top-view Y down.
// Two continuous inner copper domains, through-via access, no signal on planes.
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <iostream>
#include <vector>
#include <queue>
#include <map>
#include <set>
#include <string>
#include <random>
using namespace std;
const int W=1001,N=W*W,MAX=2*N; const double pitch=.1;
int dx[]={1,1,0,-1,-1,-1,0,1},dy[]={0,1,1,1,0,-1,-1,-1};
int X(int i){return i%W;}int Y(int i){return (i%N)/W;}
struct Cell{
 float free=10,other=10,via=10,used=10,over=0;
 int owner=-1,stamp=0,from=-1,tree=0,occupant=0,cost=0;
 void pad(double d,int n){
  if(d<free){if(owner!=n)other=free;free=d;owner=n;}
  else if(n!=owner&&d<other)other=d;
 }
 double space(int n){return owner==n?other:free;}
};
Cell g[MAX];
struct Pad{int id,through;double x,y;};
struct Route{double width;vector<int> points;};
struct Net{string name;int mode;vector<Pad> pads;vector<Route> paths;vector<int> vias;int missed=0;double priority=0;};
vector<Net> nets;
int blockCost=4; int attempt=0,tag=0;
struct Q{int i,d,score;bool operator<(const Q& b)const{return score>b.score;}};
int oct(int a,int b){int x=abs(X(a)-X(b)),y=abs(Y(a)-Y(b));return 10*max(x,y)+4*min(x,y);}
vector<pair<int,float> > stencil;
void block(int id,double rad,int n,bool via=false){
 for(auto e:stencil){
  if(e.second>rad+.83)break;
  int k=id+e.first;if(k<0||k>=MAX||k/N!=id/N||abs(X(k)-X(id))>14)continue;
  Cell &c=g[k];double d=e.second-rad;
  if(d<c.used){c.used=d;c.occupant=n;}
  if(via)g[k%N].via=min(g[k%N].via,float(d));
 }
}
void paint(int n){
 for(auto &r:nets[n].paths)for(int i:r.points)block(i,r.width/2,n);
 for(int i:nets[n].vias){block(i,.30,n,true);block(i+N,.30,n,true);}
}
bool canVia(int i,int n){
 i%=N;
 return g[i].via>.45&&g[i].used>.47&&g[i+N].used>.47;
}
int conflict[500];
const int kinds=4;
int occ[kinds][MAX];
int kind(double w){return w<.18?0:w<.29?1:w<.54?2:3;}
double widths[]={.14,.24,.42,.56};
void mark(int n,int s){
 auto put=[&](int id,double rad){
  for(auto e:stencil){
   if(e.second>=rad+.47)break;
   int k=id+e.first;if(k<0||k>=MAX||k/N!=id/N||abs(X(k)-X(id))>10)continue;
   for(int b=3;b>=0;b--){
    if(e.second>=rad+widths[b]/2+.159)break;
    occ[b][k]+=s;
   }
  }
 };
 for(auto &r:nets[n].paths)for(int i:r.points)put(i,r.width/2);
 for(int i:nets[n].vias){put(i,.28);put(i+N,.28);}
}
int penalty(int k,int i){return occ[k][i]?blockCost+min(25,occ[k][i]):0;}
int viaCost(int i){return penalty(3,i%N)+penalty(3,i%N+N);}
bool checkNet(int n,int incr){
 bool ok=true;
 for(auto &r:nets[n].paths)for(int i:r.points)if(occ[kind(r.width)][i]){g[i].over+=incr;ok=false;}
 for(int i:nets[n].vias)if(viaCost(i)){g[i].over+=incr;g[i+N].over+=incr;ok=false;}
 return ok;
}
bool findPath(int n,vector<int> &tree,Pad target,double w,bool plane){
 Net &net=nets[n];priority_queue<Q> q; ++attempt;
 const int goal=target.id;int kw=kind(w);
 auto heur=[&](int i){return plane?0:oct(i,goal)*11/10;};
 auto start=[&](int i){
  if(g[i].space(n)<w/2+.157||g[i].used<w/2+.159)return;
  int d=penalty(kw,i);g[i].cost=d;g[i].stamp=attempt;g[i].from=-1;q.push({i,d,d+heur(i)});
 };
 if(plane){start(goal);if(target.through)start(goal%N+N);}
 else for(int i:tree)start(i);
 int end=-1,newvia=-1,best=100000000,vis=0;
 while(!q.empty()&&vis++<1050000){
  Q a=q.top();q.pop();int i=a.i;
  if(g[i].cost!=a.d)continue;
  if(a.score>=best)break;
  if(plane){
   if(g[i].tree==tag){end=i;newvia=-1;break;}
   if(canVia(i,n)&&a.d+84+viaCost(i)<best){end=i;newvia=i%N;best=a.d+84+viaCost(i);}
  }else if(i==goal||(target.through&&i%N==goal%N)){end=i;break;}
  for(int k=0;k<9;k++){
   int j;int d=a.d;
   if(k==8){
    if(plane||(net.mode==3&&net.name.find("_D")==string::npos)||!canVia(i,n))continue;
    j=i<N?i+N:i-N;d+=viaCost(i)+(net.mode==3?800:net.mode==2?340:155);
   }else{
    j=i+dx[k]+W*dy[k];
    if(g[j].space(n)<w/2+.159)continue;
    if(net.name=="MUX_DP" && j<N && X(j)>=322 && X(j)<=324 && Y(j)>=219 && Y(j)<=224)continue;
    if(g[j].used<w/2+.159){if(g[j].occupant)conflict[g[j].occupant]++;continue;}
    d+=k%2?14:10;
    int prev=g[i].from;
    if(prev!=-1&&i-prev!=j-i&&prev/N==i/N){
     if((X(j)-X(i))*(X(i)-X(prev))+(Y(j)-Y(i))*(Y(i)-Y(prev))<=0)continue;
     d+=12;
    }
    d+=int(g[j].over)+penalty(kw,j);
   }
   if(g[j].stamp==attempt&&g[j].cost<=d)continue;
   g[j].cost=d;g[j].stamp=attempt;g[j].from=i;q.push({j,d,d+heur(j)});
  }
 }
 if(end<0)return false;
 Route path;path.width=w;
 for(int i=end;i!=-1;i=g[i].from){
  int j=g[i].from;path.points.push_back(i);tree.push_back(i);g[i].tree=tag;
  if(j!=-1&&i/N!=j/N)net.vias.push_back(i%N);
 }
 if(newvia>=0)net.vias.push_back(newvia);
 for(int vi:net.vias)for(auto e:stencil){
  if(e.second>=.78)break;
  g[vi+e.first].via=-1;
 }
 if(path.points.size()>1)net.paths.push_back(path);
 return true;
}
void route(int n,int round){
 Net &net=nets[n];++tag;net.paths.clear();net.vias.clear();net.missed=0;
 vector<Pad> todo=net.pads,done;vector<int> tree;
 bool plane=net.mode==1;
 todo.erase(remove_if(todo.begin(),todo.end(),[&](Pad p){return g[p.id].space(n)<.23;}),todo.end());
 if(todo.empty())return;
 auto add=[&](Pad p){done.push_back(p);tree.push_back(p.id);g[p.id].tree=tag;
 if(p.through){tree.push_back(p.id+N);g[p.id+N].tree=tag;}};
 if(!plane){add(todo.back());todo.pop_back();}
 else for(int i=int(todo.size())-1;i>=0;i--)if(todo[i].through){add(todo[i]);todo.erase(todo.begin()+i);}
 fill(conflict,conflict+500,0);
 while(!todo.empty()){
  int at=0,score=10000000;
  if(!plane)for(int j=0;j<(int)todo.size();j++)for(auto p:done){
   int d=oct(todo[j].id,p.id);if(d<score){at=j;score=d;}
  }
  Pad p=todo[at];todo.erase(todo.begin()+at);
  vector<double> widths={.14};
  if(net.mode==2)widths={.42,.24,.14};
  if(plane)widths={.24,.14};
  if(net.mode==3&&net.name.find("_D")!=string::npos)widths={.14};
  bool ok=false;
  for(double width:widths){
   if(findPath(n,tree,p,width,plane)){ok=true;break;}
  }
  if(ok)add(p);else net.missed++;
 }
 if(net.missed){
  for(int i=1;i<(int)nets.size();i++)if(conflict[i]>0)nets[i].priority-=min(60.,sqrt(conflict[i])*2.);
  net.priority+=150.;
 }
 mark(n,1);
}
int main(int argc,char**argv){
 int K,M;if(!(cin>>K>>M)||K<1||K>=499)return 2;
 nets.resize(K+1);vector<int> order;
 for(int i=1;i<=K;i++){auto &s=nets[i];cin>>s.name>>s.mode;order.push_back(i);s.priority=s.mode==3?1000:s.mode==2?450:s.mode==1?220:0;}
 for(int j=-12;j<=12;j++)for(int i=-12;i<=12;i++)stencil.push_back({j*W+i,float(hypot(i,j)*pitch)});
 sort(stencil.begin(),stencil.end(),[](pair<int,float>a,pair<int,float>b){return a.second<b.second;});
 for(int a=0;a<M;a++){
  int n,l,c;double x,y,w,h;if(!(cin>>n>>l>>x>>y>>w>>h>>c))return 3;
  y-=.05;int id=round(x/pitch)+W*round(y/pitch)+(l==2?N:0);
  if(n)nets[n].pads.push_back({id,l==12,x,y});
  for(int j=max(0,int((y-h/2-1.5)/pitch));j<=min(W-1,int((y+h/2+1.5)/pitch));j++)
   for(int i=max(0,int((x-w/2-1.5)/pitch));i<=min(W-1,int((x+w/2+1.5)/pitch));i++){
    double dx=abs(i*pitch-x),dy=abs(j*pitch-y);
    double d=c?hypot(dx,dy)-w/2:hypot(max(0.,dx-w/2),max(0.,dy-h/2));
    int u=j*W+i;
    if(l!=2)g[u].pad(d,n);
    if(l!=1)g[u+N].pad(d,n);
    g[u].via=min(g[u].via,float(d));
   }
 }
 for(int i=0;i<N;i++){
  double x=X(i)*pitch,y=Y(i)*pitch+.05;
  double gap=min(min(x,100-x),y)-.42;
  gap=min(gap,hypot(min(x,100-x)-4.5,y-4.5)-3.8);
  // The profile restricts copper to the control side. Only coil pins enter the fingers.
  double area=59.35-y;
  for(double c:{16.,33.5,53.,72.5}){
   area=min(area,hypot(x-c,y-60.5)-4.2);
   for(double z:{c-6,c+6})area=max(area,min(2.45-abs(x-z),64.7-y));
  }
  area=max(area,min(x-87.,67.9-y));
  gap=min(gap,area);
  if(x>25.5&&x<75)gap=min(gap,y-.38);
  for(int j:{i,i+N})g[j].pad(gap,0);
  g[i].via=min(g[i].via,float(gap));
 }
 vector<float> orig(N);for(int i=0;i<N;i++)orig[i]=g[i].via;
 mt19937 rng(3021);set<int> todo(order.begin(),order.end());
 int best=999999;
 for(int round=0;round<(argc>1?atoi(argv[1]):80);round++){
  blockCost=9+round*2;
  shuffle(order.begin(),order.end(),rng);
  int miss=0,via=0;
  for(int n:order)if(todo.count(n)){
   mark(n,-1);
   if(round>0&&!checkNet(n,0)){if(round%12==0 && nets[n].mode!=1)rotate(nets[n].pads.begin(),nets[n].pads.begin()+1,nets[n].pads.end());}
   else if(round>0){mark(n,1);continue;}
   route(n,round);
   for(int vi:nets[n].vias)for(auto e:stencil){
    if(e.second>=.78)break;
    g[vi+e.first].via=orig[vi+e.first];
   }
  }
  todo.clear();int length=0;
  for(int n:order){
   mark(n,-1);if(!checkNet(n,10))todo.insert(n);mark(n,1);
   miss+=nets[n].missed;via+=nets[n].vias.size();
   for(auto &p:nets[n].paths)length+=p.points.size();
  }
  int score=miss*10000+todo.size()*10000+via;
  cerr<<round<<" missed "<<miss<<" congested "<<todo.size()<<" vias "<<via<<" length "<<length<<endl;
  if(score<best){
   best=min(score,best);FILE *f=fopen("candidate.txt","w");if(!f)return 4;
   for(int n:order){
    if(todo.count(n))fprintf(f,"X %s\n",nets[n].name.c_str());
    auto &s=nets[n];const char *name=s.name.c_str();
    if(s.missed)fprintf(f,"M %s %d\n",name,s.missed);
    for(int i:s.vias)fprintf(f,"V %s %d %d\n",name,X(i),Y(i));
    for(auto &p:s.paths){
     auto &v=p.points;int i=0;
     while(i+1<(int)v.size()){
      int j=i+1;while(j+1<(int)v.size()&&v[j+1]-v[j]==v[j]-v[j-1])j++;
      if(v[i]/N==v[j]/N)fprintf(f,"L %s %d %.3f %d %d %d %d\n",name,v[i]/N+1,p.width,X(v[i]),Y(v[i]),X(v[j]),Y(v[j]));
      i=j;
     }
    }
   }
   fclose(f);
  }
  if(todo.empty())break;
 }
}
