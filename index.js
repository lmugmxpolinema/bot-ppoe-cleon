// ============================================
// WhatsApp Bot - Scheduled Monitoring Report
// PPPoE + Hotspot
// Menggunakan Baileys Library
// ============================================
//
// FITUR:
// 1. Auto kirim report sesuai jadwal (default: 07:00 & 15:00 WIB)
// 2. Monitoring PPPoE + Hotspot
// 3. Kirim ke multiple target (grup + WA pribadi)
// 4. Command /monitor untuk manual report
// 5. Konfigurasi aman menggunakan .env
//
// CARA INSTALL:
// 1. npm install
// 2. Copy .env.example menjadi .env
// 3. Edit file .env sesuai kebutuhan
// 4. npm start
// 5. Scan QR code
//
// ============================================

require('dotenv').config();
const makeWASocket = require('@whiskeysockets/baileys').default;
const {
  useMultiFileAuthState,
  DisconnectReason,
  makeInMemoryStore,
  Browsers
} = require('@whiskeysockets/baileys');
const qrcode = require('qrcode-terminal');
const axios = require('axios');
const fs = require('fs');
const cron = require('node-cron');
const pino = require('pino');

// Fix 405 error: pin WA version agar tidak auto-fetch dari server
const WA_VERSION = [2, 3000, 1033893291];

// ============================================
// KONFIGURASI DARI .ENV
// ============================================

const API_PPPOE = process.env.API_PPPOE || 'http://172.16.105.13:404/api/status';
const API_HOTSPOT = process.env.API_HOTSPOT || 'http://172.16.105.13:404/api/hotspot';
const API_TIMEOUT = parseInt(process.env.API_TIMEOUT) || 10000;
const TARGETS = (process.env.WHATSAPP_TARGETS || '').split(',').filter(t => t.trim());
const SCHEDULE_MORNING = process.env.SCHEDULE_MORNING || '07:00';
const SCHEDULE_AFTERNOON = process.env.SCHEDULE_AFTERNOON || '15:00';
const TIMEZONE = process.env.TIMEZONE || 'Asia/Jakarta';
const LOG_FILE = process.env.LOG_FILE || './log_report.txt';
const BOT_NAME = process.env.BOT_NAME || 'report-bot';

// Validasi konfigurasi
if (TARGETS.length === 0) {
  console.error('❌ Error: WHATSAPP_TARGETS tidak dikonfigurasi di .env');
  process.exit(1);
}

// ============================================
// FUNGSI LOGGING
// ============================================

function logToFile(text) {
  const now = new Date().toLocaleString('id-ID', { timeZone: TIMEZONE });
  const logText = `[${now}] ${text}`;

  fs.appendFileSync(LOG_FILE, logText + '\n');
  console.log(logText);
}

// ============================================
// FUNGSI AMBIL DATA PPPOE
// ============================================

async function getPPPoEData() {
  try {
    const response = await axios.get(API_PPPOE, { timeout: API_TIMEOUT });
    const data = response.data;

    if (!data.routers || data.routers.length === 0) {
      logToFile('⚠️ API PPPoE tidak mengembalikan data routers');
      return null;
    }

    logToFile(`✅ Data PPPoE berhasil diambil: ${data.routers.length} router`);
    return data.routers;

  } catch (error) {
    logToFile(`❌ Error ambil data PPPoE: ${error.message}`);
    return null;
  }
}

// ============================================
// FUNGSI AMBIL DATA HOTSPOT
// ============================================

async function getHotspotData() {
  try {
    const response = await axios.get(API_HOTSPOT, { timeout: API_TIMEOUT });
    const data = response.data;

    if (!data.routers || data.routers.length === 0) {
      logToFile('⚠️ API Hotspot tidak mengembalikan data routers');
      return null;
    }

    logToFile(`✅ Data Hotspot berhasil diambil: ${data.routers.length} router`);
    return data.routers;

  } catch (error) {
    logToFile(`❌ Error ambil data Hotspot: ${error.message}`);
    return null;
  }
}

// ============================================
// FUNGSI FORMAT PESAN WHATSAPP
// ============================================

function formatMonitoringMessage(pppoeRouters, hotspotRouters) {
  const now = new Date();

  // Hari
  const hari = now.toLocaleDateString('id-ID', {
    weekday: 'long',
    timeZone: TIMEZONE
  });

  // Tanggal DD/MM/YYYY
  const tanggal = now.toLocaleDateString('id-ID', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: TIMEZONE
  });

  // Jam HH:MM:SS
  const waktu = now.toLocaleTimeString('id-ID', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    timeZone: TIMEZONE
  }).replace(/\./g, ':');

  // === HEADER ===
  let text = `*Hasil Monitoring Daily ${hari}, ${tanggal}*\n`;
  text += `*${waktu} WIB*\n\n`;

  // === SECTION PPPOE ===
  text += `*PPPoE:*\n\n`;

  let totalPPPoE = 0;

  if (pppoeRouters && pppoeRouters.length > 0) {
    for (const router of pppoeRouters) {
      text += `*${router.routerName}*\n`;
      text += `${router.runningInterfaces}/${router.totalInterfaces} PPPoE\n\n`;
      totalPPPoE += router.runningInterfaces;
    }
  } else {
    text += `_Tidak ada data PPPoE_\n\n`;
  }

  text += `*Total Aktif PPPoE: ${totalPPPoE} PPPoE*\n\n`;

  // === SECTION HOTSPOT ===
  text += `*Hotspot:*\n\n`;

  let totalHotspot = 0;

  if (hotspotRouters && hotspotRouters.length > 0) {
    for (const router of hotspotRouters) {
      text += `*${router.routerName}*\n`;
      text += `${router.totalActive}/Active\n\n`;
      totalHotspot += router.totalActive;
    }
  } else {
    text += `_Tidak ada data Hotspot_\n\n`;
  }

  text += `*Total Aktif Hotspot: ${totalHotspot} Active*`;

  return text;
}

// ============================================
// FUNGSI KIRIM REPORT KE SEMUA TARGET
// ============================================

async function sendReport(sock) {
  logToFile('📤 Memulai pengiriman report...');

  // Ambil data dari kedua API secara parallel
  const [pppoeRouters, hotspotRouters] = await Promise.all([
    getPPPoEData(),
    getHotspotData()
  ]);

  if (!pppoeRouters && !hotspotRouters) {
    logToFile('⚠️ Tidak ada data sama sekali untuk dikirim');
    return;
  }

  // Format pesan
  const message = formatMonitoringMessage(pppoeRouters, hotspotRouters);

  // Kirim ke semua target
  for (const target of TARGETS) {
    try {
      const jid = target.includes('@') ? target : `${target}@s.whatsapp.net`;

      await sock.sendMessage(jid, { text: message });
      logToFile(`✅ Report dikirim ke ${jid}`);

      // Delay 2 detik antar target (anti-spam)
      await new Promise(r => setTimeout(r, 2000));

    } catch (error) {
      logToFile(`❌ Gagal kirim ke ${target}: ${error.message}`);
    }
  }

  logToFile('✅ Pengiriman report selesai\n');
}

// ============================================
// FUNGSI KONVERSI SCHEDULE KE CRON
// ============================================

function scheduleToCron(timeString) {
  const [hour, minute] = timeString.split(':');
  return `${minute} ${hour} * * *`;
}

// ============================================
// FUNGSI CONNECT WHATSAPP
// ============================================

async function connectToWhatsApp() {
  console.log('\n╔════════════════════════════════════════╗');
  console.log('║  WhatsApp Bot - Scheduled Report      ║');
  console.log('║  PPPoE + Hotspot Monitoring           ║');
  console.log('║  Powered by Baileys                   ║');
  console.log('╚════════════════════════════════════════╝\n');

  logToFile('🚀 Memulai bot WhatsApp Report...');

  // Setup auth state
  const { state, saveCreds } = await useMultiFileAuthState(`./auth_info_baileys/${BOT_NAME}`);

  // Logger dengan level error untuk mengurangi spam log
  const logger = pino({ level: 'silent' });

  // Create socket connection
  const sock = makeWASocket({
    version: WA_VERSION,
    auth: state,
    printQRInTerminal: false,
    logger,
    browser: ['Bot PPPoE', 'Chrome', '120.0.0'],
    getMessage: async (key) => {
      return { conversation: '' };
    }
  });

  // Save credentials on update
  sock.ev.on('creds.update', saveCreds);

  // Connection update handler
  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      console.clear();
      console.log('\n╔════════════════════════════════════════╗');
      console.log('║  Scan QR Code dengan WhatsApp          ║');
      console.log('╚════════════════════════════════════════╝\n');
      qrcode.generate(qr, { small: true });
      console.log('\n⏳ Menunggu scan...\n');
    }

    if (connection === 'close') {
      const shouldReconnect = lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;

      logToFile(`❌ Koneksi terputus. Reconnect: ${shouldReconnect}`);

      if (shouldReconnect) {
        logToFile('🔄 Mencoba reconnect...');
        setTimeout(() => connectToWhatsApp(), 3000);
      } else {
        logToFile('❌ Bot logged out. Silakan restart dan scan QR lagi.');
        process.exit(1);
      }
    }

    if (connection === 'open') {
      console.clear();
      console.log('\n╔════════════════════════════════════════╗');
      console.log('║  ✅ WhatsApp Bot Siap!                 ║');
      console.log('╚════════════════════════════════════════╝\n');

      logToFile('✅ WhatsApp bot berhasil terhubung!');

      // Setup scheduled tasks
      setupScheduledTasks(sock);

      console.log('📅 Jadwal Report:');
      console.log(`   • ${SCHEDULE_MORNING} ${TIMEZONE}`);
      console.log(`   • ${SCHEDULE_AFTERNOON} ${TIMEZONE}`);
      console.log('\n💬 Command: /monitor');
      console.log('📊 Monitoring: PPPoE + Hotspot');
      console.log(`📱 Targets: ${TARGETS.length} nomor/grup`);
      console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');
    }
  });

  // Message handler
  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;

    for (const msg of messages) {
      if (!msg.message) continue;

      const messageText = msg.message.conversation ||
        msg.message.extendedTextMessage?.text ||
        '';

      const from = msg.key.remoteJid;
      const isFromMe = msg.key.fromMe;

      // Command: /monitor
      if (messageText.toLowerCase() === '/monitor' && !isFromMe) {
        logToFile(`📥 Command /monitor dari ${from}`);

        try {
          // Ambil data dari kedua API
          const [pppoeRouters, hotspotRouters] = await Promise.all([
            getPPPoEData(),
            getHotspotData()
          ]);

          if (!pppoeRouters && !hotspotRouters) {
            await sock.sendMessage(from, {
              text: '⚠️ Tidak ada data monitoring yang tersedia saat ini.'
            });
            logToFile(`⚠️ Gagal kirim data ke ${from} (data kosong)`);
            continue;
          }

          const message = formatMonitoringMessage(pppoeRouters, hotspotRouters);
          await sock.sendMessage(from, { text: message });

          logToFile(`✅ Data monitoring dikirim ke ${from}`);
        } catch (error) {
          logToFile(`❌ Error handling /monitor: ${error.message}`);
        }
      }
    }
  });

  return sock;
}

// ============================================
// SETUP SCHEDULED TASKS
// ============================================

function setupScheduledTasks(sock) {
  // Schedule morning report
  const morningCron = scheduleToCron(SCHEDULE_MORNING);
  cron.schedule(morningCron, () => {
    logToFile(`⏰ TRIGGER SCHEDULED REPORT - ${SCHEDULE_MORNING} ${TIMEZONE}`);
    sendReport(sock);
  }, {
    timezone: TIMEZONE
  });

  // Schedule afternoon report
  const afternoonCron = scheduleToCron(SCHEDULE_AFTERNOON);
  cron.schedule(afternoonCron, () => {
    logToFile(`⏰ TRIGGER SCHEDULED REPORT - ${SCHEDULE_AFTERNOON} ${TIMEZONE}`);
    sendReport(sock);
  }, {
    timezone: TIMEZONE
  });

  logToFile(`✅ Scheduler aktif: ${SCHEDULE_MORNING} & ${SCHEDULE_AFTERNOON} ${TIMEZONE}`);
}

// ============================================
// START BOT
// ============================================

connectToWhatsApp().catch(err => {
  logToFile(`❌ Fatal error: ${err.message}`);
  console.error('Fatal error:', err);
  process.exit(1);
});
