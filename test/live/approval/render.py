# The screen a terminal would show after these bytes: cursor moves, erases, line and character edits.
import re,sys
W,H=130,50
b=open(sys.argv[1],'rb').read().decode('utf8','ignore'); g=[[' ']*W for _ in range(H)]; x=y=0; top,bot=0,H-1; i=0
def scroll():
    g.pop(top); g.insert(bot,[' ']*W)
while i<len(b):
    c=b[i]
    if c=='\x1b':
        m=re.match(r'\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1bP.*?\x1b\\|\x1b\[([0-?]*)([ -/]*)([@-~])|\x1b[()][A-Z0-9]|\x1b.',b[i:],re.S)
        if not m: i+=1; continue
        i+=m.end(); f=m.group(3)
        if not f: continue
        a=m.group(1)
        if a[:1] in '?><=' and a: continue
        n=[int(v) if v.isdigit() else 0 for v in a.split(';')]; k=n[0] or 1
        if f=='A': y=max(0,y-k)
        elif f in 'B': y=min(H-1,y+k)
        elif f=='C': x=min(W-1,x+k)
        elif f=='D': x=max(0,x-k)
        elif f=='G': x=min(W-1,k-1)
        elif f=='d': y=min(H-1,k-1)
        elif f=='E': y=min(H-1,y+k); x=0
        elif f=='F': y=max(0,y-k); x=0
        elif f in 'Hf': y=min(H-1,k-1); x=min(W-1,((n[1] if len(n)>1 else 1) or 1)-1)
        elif f=='J':
            if n[0]==0: g[y][x:]=[' ']*(W-x); g[y+1:]=[[' ']*W for _ in range(H-y-1)]
            else: g=[[' ']*W for _ in range(H)]
        elif f=='K':
            if n[0]==0: g[y][x:]=[' ']*(W-x)
            elif n[0]==1: g[y][:x+1]=[' ']*(x+1)
            else: g[y]=[' ']*W
        elif f=='X': g[y][x:x+k]=[' ']*len(g[y][x:x+k])
        elif f=='r': top,bot=(n[0] or 1)-1,((n[1] if len(n)>1 else H) or H)-1; bot=min(bot,H-1)
        elif f=='S':
            for _ in range(k): scroll()
        elif f=='L':
            for _ in range(k): g.pop(bot); g.insert(y,[' ']*W)
        elif f=='M':
            for _ in range(k): g.pop(y); g.insert(bot,[' ']*W)
        elif f=='P': g[y]=(g[y][:x]+g[y][x+k:]+[' ']*k)[:W]
        continue
    i+=1
    if c=='\r': x=0
    elif c=='\n':
        if y==bot: scroll()
        else: y=min(H-1,y+1)
    elif c=='\b': x=max(0,x-1)
    elif c>=' ':
        if x>=W:
            x=0
            if y==bot: scroll()
            else: y+=1
        g[y][x]=c; x+=1
t='\n'.join(''.join(r).rstrip() for r in g).strip('\n'); print(re.sub(r'\n{3,}','\n\n',t))
