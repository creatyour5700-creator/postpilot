# PostPilot

Self-hosted social media automation + AI reels. Ek hi jagah se post banao, schedule karo, aur AI se reel banao — apne server par, bina monthly fees.

## Kya kya karta hai

| Feature | Detail |
|---|---|
| **New post** | Text + photo/video, ek saath kai accounts par |
| **AI writer** | Topic do, post likh do (Hindi / Hinglish / Urdu / English) |
| **Scheduling** | Date-time pick karo, server khud post karta hai (PC band ho to bhi) |
| **AI reels** | Idea → script → AI voice → photos → subtitles → MP4 (9:16, ready for Reels/Shorts) |
| **Accounts** | Telegram channel, Facebook Page, Instagram Business, WordPress, X (share link) |
| **Auto-share** | Blog / RSS ka har naya article automatically post |
| **Test button** | Har account par ek test post bhej kar check |

## Quick start (Windows)

```powershell
cd postpilot
node server.js
```

Open http://localhost:3000 → pehli baar admin account banao → uske baad login.

Zaroori cheezein:

- Node.js 22.5+ (node:sqlite built-in)
- Python 3 + `pip install edge-tts`
- ffmpeg (PATH mein hona chahiye)

## Deploy (24/7, PC band hone par bhi chale)

Kisi bhi VPS par (Ubuntu):

```bash
# 1. Docker install (ek baar)
curl -fsSL https://get.docker.com | sh

# 2. App chalao
docker build -t postpilot .
docker run -d --name postpilot -p 80:3000 \
  -v /opt/postpilot-data:/app/data \
  --restart unless-stopped postpilot
```

Ya bina Docker:

```bash
sudo apt update && sudo apt install -y nodejs npm ffmpeg python3-pip
pip3 install edge-tts --break-system-packages
npm install -g pm2
cd postpilot && pm2 start server.js --name postpilot && pm2 save && pm2 startup
```

Phir domain point karo (Cloudflare free) aur Settings → Public site URL mein wahi URL daalo.

## Accounts connect karna

### Telegram (sabse easy, 2 minute)
1. Telegram par **@BotFather** → `/newbot` → token copy karo
2. Bot ko apne channel mein **admin** banao
3. Accounts → Telegram → token + channel (`@yourchannel`) → Add
4. **Test** dabao

### Facebook Page
1. [developers.facebook.com](https://developers.facebook.com) par app banao (type: Business)
2. Graph API Explorer mein `pages_manage_posts`, `pages_read_engagement` permission lo
3. Page select karke **long-lived Page access token** lo
4. Page ID + token add karo

### Instagram (Business account)
1. Instagram Business account ko Facebook Page se link karo
2. Wahi Page token, par `instagram_basic` + `instagram_content_publish` permission ke saath
3. **Settings → Public site URL** zaroori hai (Instagram ko media ka public link chahiye)

### WordPress
Users → Profile → Application Passwords → naya password banao → paste karo.

## AI provider

Default: built-in free AI (koi key nahi chahiye).
Behtar quality ke liye Settings mein Google Gemini ka free API key daal sakte ho ([aistudio.google.com](https://aistudio.google.com/apikey)).

## Data

Sab kuch `data/app.db` (SQLite) + `data/media/` mein. Backup = yeh do cheezein copy kar lo.

## Notes

- Instagram/YouTube jaisi services ke API rules unke apne hain — token expire ho to dobara generate karna padta hai.
- Reels server par render hote hain (ffmpeg), isliye VPS par thoda time lagta hai (~2–5 min per reel).
- X (Twitter) free API posting allow nahi karta, isliye wahan one-tap share link banta hai.
