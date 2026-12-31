const { exec } = require('child_process');
const fs = require('fs').promises;
const util = require('util');
const execPromise = util.promisify(exec);

// ─── PROXY TƏNZİMLƏMƏLƏRİ ───────────────────────────────────────────────────
// Nümunə: "http://istifadəçi:şifrə@proxy.server:port"
const PROXY_URL = process.env.PROXY_URL || "";
const PROXY_ARG = PROXY_URL ? `--proxy "${PROXY_URL}"` : "";

const EXEC_TIMEOUT = 35000;
const DOWNLOAD_TIMEOUT = 200000;

// ─── YouTube cookie helper ───────────────────────────────────────────────────
function getYouTubeCookieArg() {
  return global.getYoutubeCookieArg ? global.getYoutubeCookieArg() : '';
}

// ─── Cross-platform fayl ölçüsü yoxlaması ────────────────────────────────────
async function getFileSize(filePath) {
  try {
    const stat = await fs.stat(filePath);
    return stat.size;
  } catch {
    return 0;
  }
}

// ─── Cross-platform fayl silmə ───────────────────────────────────────────────
async function removeFile(filePath) {
  try {
    await fs.unlink(filePath);
  } catch {
    // mövcud deyilsə ignore et
  }
}

// ─── Xəta səbəbini kəsmədən çıxarmaq ─────────────────────────────────────────
function formatErr(err, maxLen = 300) {
  return (err?.stderr || err?.message || '').replace(/\s+/g, ' ').trim().substring(0, maxLen);
}

class YtDlpService {
  constructor() {
    this.youtubeStrategies = [
      { name: 'tv_embedded', args: '--extractor-args "youtube:player_client=tv_embedded"' },
      { name: 'ios',         args: '--extractor-args "youtube:player_client=ios" --user-agent "com.google.ios.youtube/19.29.1 (iPhone16,2; U; CPU iOS 17_5_1 like Mac OS X;)"' },
      { name: 'android_vr',  args: '--extractor-args "youtube:player_client=android_vr" --user-agent "com.google.android.apps.youtube.vr.oculus/1.56.21 (Linux; U; Android 12)"' },
      { name: 'web_creator', args: '--extractor-args "youtube:player_client=web_creator"' },
      { name: 'mweb',        args: '--extractor-args "youtube:player_client=mweb"' },
      { name: 'default',     args: '' },
    ];

    this.tiktokHostnames = [
      'api22-normal-c-useast2a.tiktokv.com',
      'api16-normal-c-useast2a.tiktokv.com',
      'api-normal-c-useast2a.tiktokv.com',
    ];

    this.instagramStrategies = [
      {
        name: 'ig_high_quality',
        args: '--extractor-args "instagram:video_quality=high" --add-header "User-Agent:Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15"',
      },
      {
        name: 'ig_default',
        args: '--add-header "User-Agent:Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36"',
      },
      {
        name: 'ig_desktop',
        args: '--add-header "User-Agent:Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"',
      },
    ];
  }

  // ─── URL növü ──────────────────────────────────────────────────────────────

  isYouTube(url) {
    return url.includes('youtube.com') || url.includes('youtu.be');
  }

  isTikTok(url) {
    return url.includes('tiktok.com') || url.includes('vt.tiktok.com') || url.includes('vm.tiktok.com');
  }

  isInstagram(url) {
    return url.includes('instagram.com') || url.includes('instagr.am');
  }

  isFacebook(url) {
    return url.includes('facebook.com') || url.includes('fb.watch') || url.includes('fb.com');
  }

  // ─── Info ──────────────────────────────────────────────────────────────────

  async getVideoInfo(url) {
    if (this.isYouTube(url))   return await this.getYouTubeInfo(url);
    if (this.isTikTok(url))    return await this.getTikTokInfo(url);
    if (this.isInstagram(url)) return await this.getInstagramInfo(url);
    if (this.isFacebook(url))  return await this.getFacebookInfo(url);
    return await this.getGenericInfo(url);
  }

  // ─── YouTube Info ──────────────────────────────────────────────────────────

  async getYouTubeInfo(url) {
    const ytCookieArg = getYouTubeCookieArg();
    if (ytCookieArg) {
      console.log('🍪 YouTube cookie istifadə olunur');
    } else {
      console.log('⚠️ YouTube cookie YOXDUR');
    }

    let lastErr = null;
    for (const strategy of this.youtubeStrategies) {
      try {
        console.log(`📡 YouTube strategiya: ${strategy.name}`);
        const args = `${ytCookieArg} ${strategy.args}`.trim();
        const data = await this.extractWithArgs(url, args);
        if (data?.formats) return this.processYouTubeData(data);
      } catch (err) {
        lastErr = err;
        console.log(`⚠️ ${strategy.name} uğursuz: ${formatErr(err)}`);
      }
    }
    throw new Error(`YouTube: bütün metodlar uğursuz (${formatErr(lastErr, 200)})`);
  }

  processYouTubeData(data) {
    const qualities = [];
    const formats   = data.formats || [];

    const audioBest = formats
      .filter(f => f.acodec && f.acodec !== 'none' && (!f.vcodec || f.vcodec === 'none'))
      .sort((a, b) => (b.abr || 0) - (a.abr || 0))[0];

    const v1080 = formats
      .filter(f => f.height === 1080 && f.vcodec && f.vcodec !== 'none' && (!f.acodec || f.acodec === 'none'))
      .sort((a, b) => (b.filesize || 0) - (a.filesize || 0))[0];

    if (v1080 && audioBest) {
      qualities.push({
        label: '1080p HD', value: '1080p',
        videoFormatId: v1080.format_id, audioFormatId: audioBest.format_id,
        filesize: (v1080.filesize || 0) + (audioBest.filesize || 0),
        ext: 'mp4', needsMerge: true, _source: 'ytdlp',
      });
    }

    for (const res of [720, 480, 360]) {
      const combined = formats
        .filter(f => f.height === res && f.vcodec && f.vcodec !== 'none' && f.acodec && f.acodec !== 'none')
        .sort((a, b) => (b.filesize || 0) - (a.filesize || 0))[0];

      if (combined) {
        qualities.push({
          label: `${res}p`, value: `${res}p`,
          formatId: combined.format_id, filesize: combined.filesize || null,
          ext: 'mp4', needsMerge: false, _source: 'ytdlp',
        });
      } else if (audioBest) {
        const vOnly = formats
          .filter(f => f.height === res && f.vcodec && f.vcodec !== 'none' && (!f.acodec || f.acodec === 'none'))
          .sort((a, b) => (b.filesize || 0) - (a.filesize || 0))[0];
        if (vOnly) {
          qualities.push({
            label: `${res}p`, value: `${res}p`,
            videoFormatId: vOnly.format_id, audioFormatId: audioBest.format_id,
            filesize: (vOnly.filesize || 0) + (audioBest.filesize || 0),
            ext: 'mp4', needsMerge: true, _source: 'ytdlp',
          });
        }
      }
    }

    if (audioBest) {
      qualities.push({
        label: 'MP3 (Audio)', value: 'audio',
        formatId: audioBest.format_id, filesize: audioBest.filesize || null,
        ext: 'm4a', needsMerge: false, _source: 'ytdlp',
      });
    }

    return {
      title:     data.title || 'YouTube Video',
      thumbnail: data.thumbnail || '',
      duration:  this.formatDuration(data.duration || 0),
      uploader:  data.uploader || '',
      platform:  'youtube',
      qualities,
    };
  }

  // ─── TikTok Info ───────────────────────────────────────────────────────────

  async getTikTokInfo(url) {
    let lastErr = null;

    for (const hostname of this.tiktokHostnames) {
      try {
        console.log(`📡 TikTok info hostname: ${hostname}`);
        const args = `--extractor-args "tiktok:api_hostname=${hostname}"`;
        const data = await this.extractWithArgs(url, args);
        if (data) return this.processTikTokData(data);
      } catch (err) {
        console.log(`⚠️ TikTok hostname ${hostname} uğursuz: ${formatErr(err)}`);
        lastErr = err;
      }
    }

    try {
      console.log('📡 TikTok info: default (son cəhd)');
      const data = await this.extractWithArgs(url, '');
      if (data) return this.processTikTokData(data);
    } catch (err) {
      lastErr = err;
    }

    throw new Error(`TikTok məlumat alınmadı: ${formatErr(lastErr, 200)}`);
  }

  processTikTokData(data) {
    return {
      title:     data.title || 'TikTok Video',
      thumbnail: data.thumbnail || '',
      duration:  this.formatDuration(data.duration || 0),
      uploader:  data.uploader || data.channel || '',
      platform:  'tiktok',
      qualities: [
        {
          label: 'HD Video', value: 'video',
          formatId: 'best', url: null, filesize: null,
          ext: 'mp4', needsMerge: false, _source: 'tiktok_direct',
        },
        {
          label: 'MP3 (Audio)', value: 'audio',
          formatId: 'bestaudio', url: null, filesize: null,
          ext: 'm4a', needsMerge: false, _source: 'tiktok_audio',
        },
      ],
    };
  }

  // ─── Instagram Info ────────────────────────────────────────────────────────

  async getInstagramInfo(url) {
    let lastErr = null;

    const igCookieArg = global.getInstagramCookieArg
      ? global.getInstagramCookieArg()
      : '';

    for (const strategy of this.instagramStrategies) {
      try {
        console.log(`📡 Instagram info: ${strategy.name}`);
        const args = `${igCookieArg} ${strategy.args}`.trim();
        const data = await this.extractWithArgs(url, args);
        if (data) return this.processInstagramData(data);
      } catch (err) {
        console.log(`⚠️ Instagram ${strategy.name} uğursuz: ${formatErr(err)}`);
        lastErr = err;
      }
    }

    throw new Error(`Instagram məlumat alınmadı: ${formatErr(lastErr, 200)}`);
  }

  processInstagramData(data) {
    return {
      title:     data.title || data.description?.substring(0, 80) || 'Instagram Video',
      thumbnail: data.thumbnail || '',
      duration:  this.formatDuration(data.duration || 0),
      uploader:  data.uploader || data.channel || '',
      platform:  'instagram',
      qualities: [
        {
          label: 'HD Video', value: 'video',
          formatId: 'best', url: null, filesize: null,
          ext: 'mp4', needsMerge: false, _source: 'instagram_direct',
        },
        {
          label: 'MP3 (Audio)', value: 'audio',
          formatId: 'bestaudio', url: null, filesize: null,
          ext: 'm4a', needsMerge: false, _source: 'instagram_audio',
        },
      ],
    };
  }

  // ─── Facebook Info ─────────────────────────────────────────────────────────

  async getFacebookInfo(url) {
    let lastErr = null;

    const strategies = [
      '--add-header "User-Agent:Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15"',
      '--add-header "User-Agent:Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36"',
      '',
    ];

    for (const args of strategies) {
      try {
        console.log(`📡 Facebook info: "${args.substring(0, 40) || 'default'}"`);
        const data = await this.extractWithArgs(url, args);
        if (data) return this.processFacebookData(data);
      } catch (err) {
        console.log(`⚠️ Facebook info uğursuz: ${formatErr(err)}`);
        lastErr = err;
      }
    }

    throw new Error(`Facebook məlumat alınmadı: ${formatErr(lastErr, 200)}`);
  }

  processFacebookData(data) {
    return {
      title:     data.title || data.description?.substring(0, 80) || 'Facebook Video',
      thumbnail: data.thumbnail || '',
      duration:  this.formatDuration(data.duration || 0),
      uploader:  data.uploader || data.channel || '',
      platform:  'facebook',
      qualities: [
        {
          label: 'HD Video', value: 'video',
          formatId: 'best', url: null, filesize: null,
          ext: 'mp4', needsMerge: false, _source: 'facebook_direct',
        },
        {
          label: 'MP3 (Audio)', value: 'audio',
          formatId: 'bestaudio', url: null, filesize: null,
          ext: 'm4a', needsMerge: false, _source: 'facebook_audio',
        },
      ],
    };
  }

  // ─── Generic Info ──────────────────────────────────────────────────────────

  async getGenericInfo(url) {
    try {
      const data = await this.extractWithArgs(url, '');
      return this.processGenericData(data, url);
    } catch (err) {
      throw new Error(`Məlumat alınmadı: ${formatErr(err, 200)}`);
    }
  }

  processGenericData(data, url) {
    let platform = 'other';
    if (url.includes('facebook.com') || url.includes('fb.watch')) platform = 'facebook';
    else if (url.includes('twitter.com') || url.includes('x.com')) platform = 'twitter';

    return {
      title:     data.title || 'Video',
      thumbnail: data.thumbnail || '',
      duration:  this.formatDuration(data.duration || 0),
      uploader:  data.uploader || data.channel || '',
      platform,
      qualities: [
        {
          label: 'HD Video', value: 'video',
          formatId: 'best', url: null, filesize: null,
          ext: 'mp4', needsMerge: false, _source: 'generic_direct',
        },
        {
          label: 'MP3 (Audio)', value: 'audio',
          formatId: 'bestaudio', url: null, filesize: null,
          ext: 'm4a', needsMerge: false, _source: 'generic_audio',
        },
      ],
    };
  }

  // ─── Download metodları ────────────────────────────────────────────────────

  async downloadByUrl(directUrl, outputPath) {
    const proxyCmd = PROXY_URL ? `-x "${PROXY_URL}"` : "";
    const cmd = `curl -L ${proxyCmd} --max-time 180 --retry 2 --retry-delay 3 -o "${outputPath}" "${directUrl}"`;
    console.log(`📥 curl download: ${directUrl.substring(0, 80)}...`);
    await execPromise(cmd, { timeout: 190000 });
  }

  async downloadFormat(originalUrl, formatId, outputPath) {
    const ytCookieArg = this.isYouTube(originalUrl) ? getYouTubeCookieArg() : '';
    const cmd = `yt-dlp ${PROXY_ARG} ${ytCookieArg} -f "${formatId}" --no-playlist --retries 3 --socket-timeout 20 -o "${outputPath}" "${originalUrl}"`;
    console.log(`📥 yt-dlp format: ${formatId}`);
    await execPromise(cmd, { timeout: DOWNLOAD_TIMEOUT, maxBuffer: 5 * 1024 * 1024 });
  }

  // ─── Audio download ────────────────────────────────────────────────────────

  async downloadAudio(url, outputPath, platform) {
    console.log(`🎵 downloadAudio: platform=${platform}, url=${url.substring(0, 60)}`);

    if (platform === 'tiktok') {
      return await this.downloadTikTokAudio(url, outputPath);
    }

    let extraArgs = '';
    if (platform === 'instagram') {
      const igCookieArg = global.getInstagramCookieArg ? global.getInstagramCookieArg() : '';
      extraArgs = `${igCookieArg} --extractor-args "instagram:video_quality=high"`.trim();
    } else if (platform === 'youtube') {
      extraArgs = getYouTubeCookieArg();
    }

    const strategies = [
      {
        name: 'direct_m4a',
        cmd:  `yt-dlp ${PROXY_ARG} ${extraArgs} `
          + `-f "bestaudio[ext=m4a]/bestaudio[ext=aac]" `
          + `--no-playlist --retries 2 --socket-timeout 20 `
          + `-o "${outputPath}" "${url}"`,
      },
      {
        name: 'extract_x',
        cmd:  `yt-dlp ${PROXY_ARG} ${extraArgs} `
          + `-f "best" -x --audio-format m4a --audio-quality 0 `
          + `--no-playlist --retries 2 --socket-timeout 20 `
          + `-o "${outputPath}" "${url}"`,
      },
      {
        name: 'bestaudio_convert',
        cmd:  `yt-dlp ${PROXY_ARG} ${extraArgs} `
          + `-f "bestaudio" -x --audio-format m4a `
          + `--no-playlist --retries 2 --socket-timeout 20 `
          + `-o "${outputPath}" "${url}"`,
      },
    ];

    let lastErr = null;
    for (const strategy of strategies) {
      try {
        console.log(`🎵 Audio strategy: ${strategy.name} (${platform})`);
        await execPromise(strategy.cmd, { timeout: DOWNLOAD_TIMEOUT, maxBuffer: 5 * 1024 * 1024 });

        const size = await getFileSize(outputPath);
        if (size > 0) {
          console.log(`✅ Audio OK (${strategy.name}): ${size} bytes`);
          return;
        }
        throw new Error('Fayl boş gəldi');
      } catch (err) {
        console.log(`⚠️ Audio ${strategy.name} uğursuz: ${formatErr(err)}`);
        lastErr = err;
        await removeFile(outputPath);
      }
    }

    throw new Error(`Audio download uğursuz (${platform}): ${formatErr(lastErr, 200)}`);
  }

  // ─── TikTok audio: video yüklə → ffmpeg extract ───────────────────────────

  async downloadTikTokAudio(url, outputPath) {
    console.log(`🎵 TikTok audio: video→ffmpeg strategiyası`);
    let lastErr = null;

    for (const hostname of this.tiktokHostnames) {
      const tmpVideo = outputPath.replace('.m4a', `_tmpvideo.mp4`);

      try {
        console.log(`🎵 TikTok audio → video yüklə (${hostname})`);

        const dlCmd = `yt-dlp ${PROXY_ARG} `
          + `--extractor-args "tiktok:api_hostname=${hostname}" `
          + `-f "best[ext=mp4]/best" `
          + `--no-playlist --retries 2 --socket-timeout 20 `
          + `-o "${tmpVideo}" "${url}"`;

        await execPromise(dlCmd, { timeout: DOWNLOAD_TIMEOUT, maxBuffer: 5 * 1024 * 1024 });

        const videoSize = await getFileSize(tmpVideo);
        if (videoSize === 0) throw new Error('Video fayl boş gəldi');
        console.log(`✅ TikTok video yükləndi (${hostname}): ${videoSize} bytes`);

        console.log(`🎵 FFmpeg audio extract...`);
        const ffCmd = `ffmpeg -i "${tmpVideo}" -vn -acodec aac -ab 192k -y "${outputPath}"`;
        await execPromise(ffCmd, { timeout: 60000 });

        await removeFile(tmpVideo);

        const audioSize = await getFileSize(outputPath);
        if (audioSize === 0) throw new Error('Audio fayl boş gəldi');

        console.log(`✅ TikTok audio OK (${hostname}): ${audioSize} bytes`);
        return;

      } catch (err) {
        console.log(`⚠️ TikTok audio ${hostname} uğursuz: ${formatErr(err)}`);
        lastErr = err;
        await removeFile(tmpVideo);
        await removeFile(outputPath);
      }
    }

    throw new Error(`TikTok audio bütün hostname-lər uğursuz: ${formatErr(lastErr, 200)}`);
  }

  // ─── YouTube audio server-side ────────────────────────────────────────────

  async downloadYoutubeAudio(url, outputPath) {
    console.log(`🎵 YouTube audio server-side: ${url.substring(0, 60)}`);
    const ytCookieArg = getYouTubeCookieArg();

    if (ytCookieArg) {
      console.log('🍪 YouTube audio cookie istifadə olunur');
    } else {
      console.log('⚠️ YouTube audio cookie YOXDUR');
    }

    const strategies = [
      {
        name: 'format_140',
        cmd:  `yt-dlp ${PROXY_ARG} ${ytCookieArg} -f "140/bestaudio[ext=m4a]/bestaudio[ext=aac]" `
          + `--no-playlist --retries 3 --socket-timeout 20 `
          + `-o "${outputPath}" "${url}"`,
      },
      {
        name: 'extract_x',
        cmd:  `yt-dlp ${PROXY_ARG} ${ytCookieArg} -f "bestaudio" -x --audio-format m4a --audio-quality 0 `
          + `--no-playlist --retries 3 --socket-timeout 20 `
          + `-o "${outputPath}" "${url}"`,
      },
      {
        name: 'tv_embedded',
        cmd:  `yt-dlp ${PROXY_ARG} ${ytCookieArg} --extractor-args "youtube:player_client=tv_embedded" `
          + `-f "140/bestaudio[ext=m4a]" `
          + `--no-playlist --retries 3 --socket-timeout 20 `
          + `-o "${outputPath}" "${url}"`,
      },
      {
        name: 'ios_client',
        cmd:  `yt-dlp ${PROXY_ARG} ${ytCookieArg} --extractor-args "youtube:player_client=ios" `
          + `--user-agent "com.google.ios.youtube/19.29.1 (iPhone16,2; U; CPU iOS 17_5_1 like Mac OS X;)" `
          + `-f "140/bestaudio[ext=m4a]" `
          + `--no-playlist --retries 3 --socket-timeout 20 `
          + `-o "${outputPath}" "${url}"`,
      },
    ];

    let lastErr = null;
    for (const strategy of strategies) {
      try {
        console.log(`🎵 YouTube audio strategy: ${strategy.name}`);
        await execPromise(strategy.cmd, { timeout: DOWNLOAD_TIMEOUT, maxBuffer: 5 * 1024 * 1024 });

        const size = await getFileSize(outputPath);
        if (size > 0) {
          console.log(`✅ YouTube audio OK (${strategy.name}): ${size} bytes`);
          return;
        }
        throw new Error('Fayl boş gəldi');
      } catch (err) {
        console.log(`⚠️ YouTube audio ${strategy.name} uğursuz: ${formatErr(err)}`);
        lastErr = err;
        await removeFile(outputPath);
      }
    }

    throw new Error(`YouTube audio bütün strategiyalar uğursuz: ${formatErr(lastErr, 200)}`);
  }

  // ─── TikTok video download — 3 hostname fallback ──────────────────────────

  async downloadTikTok(url, outputPath) {
    let lastErr = null;

    for (const hostname of this.tiktokHostnames) {
      try {
        console.log(`📥 TikTok download hostname: ${hostname}`);
        const cmd = `yt-dlp ${PROXY_ARG} `
          + `--extractor-args "tiktok:api_hostname=${hostname}" `
          + `-f "bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best" `
          + `--no-playlist --retries 2 --socket-timeout 20 `
          + `--merge-output-format mp4 `
          + `-o "${outputPath}" "${url}"`;

        await execPromise(cmd, { timeout: DOWNLOAD_TIMEOUT, maxBuffer: 5 * 1024 * 1024 });

        const size = await getFileSize(outputPath);
        if (size > 0) {
          console.log(`✅ TikTok download OK (${hostname}): ${size} bytes`);
          return;
        }
        throw new Error('Fayl boş gəldi');
      } catch (err) {
        console.log(`⚠️ TikTok hostname ${hostname} uğursuz: ${formatErr(err)}`);
        lastErr = err;
        await removeFile(outputPath);
      }
    }

    try {
      console.log('📥 TikTok download: son cəhd (default)');
      const cmd = `yt-dlp ${PROXY_ARG} -f "best" --no-playlist --retries 2 --socket-timeout 20 -o "${outputPath}" "${url}"`;
      await execPromise(cmd, { timeout: DOWNLOAD_TIMEOUT, maxBuffer: 5 * 1024 * 1024 });

      const size = await getFileSize(outputPath);
      if (size > 0) {
        console.log(`✅ TikTok download OK (default): ${size} bytes`);
        return;
      }
      throw new Error('Son cəhd də uğursuz');
    } catch (err) {
      lastErr = err;
    }

    throw new Error(`TikTok yükləmə uğursuz: ${formatErr(lastErr, 200)}`);
  }

  // ─── Instagram download — 3 strategy fallback ─────────────────────────────

  async downloadInstagram(url, outputPath) {
    let lastErr = null;

    const igCookieArg = global.getInstagramCookieArg
      ? global.getInstagramCookieArg()
      : '';

    if (igCookieArg) {
      console.log(`🍪 Instagram cookie istifadə olunur`);
    } else {
      console.log(`⚠️ Instagram cookie YOXDUR — uğur şansı aşağıdır`);
    }

    for (const strategy of this.instagramStrategies) {
      try {
        console.log(`📥 Instagram download: ${strategy.name}`);
        const cmd = `yt-dlp ${PROXY_ARG} ${igCookieArg} `
          + `${strategy.args} `
          + `-f "bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best" `
          + `--no-playlist --retries 2 --socket-timeout 20 `
          + `--merge-output-format mp4 `
          + `-o "${outputPath}" "${url}"`;

        await execPromise(cmd, { timeout: DOWNLOAD_TIMEOUT, maxBuffer: 5 * 1024 * 1024 });

        const size = await getFileSize(outputPath);
        if (size > 0) {
          console.log(`✅ Instagram download OK (${strategy.name}): ${size} bytes`);
          return;
        }
        throw new Error('Fayl boş gəldi');
      } catch (err) {
        console.log(`⚠️ Instagram ${strategy.name} uğursuz: ${formatErr(err)}`);
        lastErr = err;
        await removeFile(outputPath);
      }
    }

    throw new Error(`Instagram yükləmə uğursuz: ${formatErr(lastErr, 200)}`);
  }

  // ─── Generic/Facebook direct download ─────────────────────────────────────

  async downloadDirect(originalUrl, outputPath, platform) {
    if (platform === 'tiktok')    return await this.downloadTikTok(originalUrl, outputPath);
    if (platform === 'instagram') return await this.downloadInstagram(originalUrl, outputPath);

    const ytCookieArg = this.isYouTube(originalUrl) ? getYouTubeCookieArg() : '';
    const cmd = `yt-dlp ${PROXY_ARG} ${ytCookieArg} `
      + `-f "bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best" `
      + `--no-playlist --retries 3 --socket-timeout 20 `
      + `--merge-output-format mp4 `
      + `-o "${outputPath}" "${originalUrl}"`;

    console.log(`📥 yt-dlp direct (${platform}): ${originalUrl.substring(0, 60)}`);
    await execPromise(cmd, { timeout: DOWNLOAD_TIMEOUT, maxBuffer: 5 * 1024 * 1024 });
  }

  // ─── Yardımçılar ───────────────────────────────────────────────────────────

  async extractWithArgs(url, args) {
    const cmd = `yt-dlp ${PROXY_ARG} ${args} --dump-json --no-playlist --socket-timeout 20 "${url}"`;
    console.log(`📡 yt-dlp extract: ${url.substring(0, 60)}`);
    const { stdout } = await execPromise(cmd, {
      timeout: EXEC_TIMEOUT,
      maxBuffer: 20 * 1024 * 1024,
    });
    return JSON.parse(stdout);
  }

  formatDuration(seconds) {
    if (!seconds) return '00:00';
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = Math.floor(seconds % 60);
    if (h > 0) return `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
    return `${m}:${s.toString().padStart(2, '0')}`;
  }

  heightToLabel(height) {
    if (height >= 1080) return '1080p HD';
    if (height >= 720)  return '720p';
    if (height >= 480)  return '480p';
    if (height >= 360)  return '360p';
    return null;
  }
}

module.exports = new YtDlpService();
