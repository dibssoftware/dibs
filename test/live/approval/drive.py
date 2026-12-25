# Runs the real Claude Code in a terminal of its own and keeps each approval screen it shows (prompts.json).
# PRESS_KEY answers the first one: 1 yes, 2 yes and don't ask again.
# usage: drive.py <claude> <port> <home>
import os,pty,sys,time,select,json,re,subprocess,signal,struct,fcntl,termios
claude,port,home=sys.argv[1:4]; root=os.path.dirname(os.path.abspath(__file__))
work=f'{home}/work'; cfg=f'{home}/cfg'
env={k:v for k,v in os.environ.items() if not re.match(r'CLAUDE|ANTHROPIC|AI_AGENT|DIBS|T3',k)}
env.update(HOME=home,CLAUDE_CONFIG_DIR=cfg,ANTHROPIC_BASE_URL=f'http://127.0.0.1:{port}',ANTHROPIC_API_KEY='sk-ant-local-test-000000000000000000',DIBS_HOME=f'{home}/dibs',CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC='1',DISABLE_AUTOUPDATER='1',TERM='xterm-256color')
pid,fd=pty.fork()
if pid==0:
    os.chdir(work); os.execve(claude,[claude,'--permission-mode','default','build the app'],env)
fcntl.ioctl(fd,termios.TIOCSWINSZ,struct.pack('HHHH',50,130,0,0))
buf=b''; end=time.time()+45
seen=[]; answer=os.environ.get('PRESS_KEY','2'); quiet=time.time()
def read(t):
    global buf
    stop=time.time()+t
    while time.time()<stop:
        if select.select([fd],[],[],0.2)[0]:
            try: buf+=os.read(fd,65536)
            except OSError: return
def draw():
    open(f'{home}/now.raw','wb').write(buf); return subprocess.run([sys.executable,f'{root}/render.py',f'{home}/now.raw'],capture_output=True,text=True).stdout
while time.time()<end:
    read(1.5); t=draw()
    if 'Do you want to proceed?' in t.split('build the app')[-1] and '1. Yes' in t:
        seen.append(t)
        if len(seen)==1: os.write(fd,answer.encode()); read(3)
        else: break
    elif re.search(r'finished',t): read(1); break
open(f'{home}/prompts.json','w').write(json.dumps(seen))
os.kill(pid,signal.SIGKILL)
