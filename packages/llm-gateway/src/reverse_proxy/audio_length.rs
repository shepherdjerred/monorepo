//! Playing time of an uploaded recording, read from its own headers.
//!
//! Used only when a transcription response does not state the duration it billed.

/// Seconds of audio in a WAV or MP3 file. `None` for any other format or a damaged header.
pub(super) fn seconds(file: &[u8]) -> Option<f64> {
    wav_seconds(file).or_else(|| mp3_seconds(file))
}

fn wav_seconds(file: &[u8]) -> Option<f64> {
    if file.get(..4)? != b"RIFF" || file.get(8..12)? != b"WAVE" {
        return None;
    }
    let mut at = 12;
    let mut bytes_per_second = None;
    loop {
        let id = file.get(at..at + 4)?;
        let declared = usize::try_from(u32_le(file, at + 4)?).ok()?;
        let content = at + 8;
        if id == b"fmt " {
            bytes_per_second = Some(u32_le(file, content + 8)?).filter(|rate| *rate > 0);
        } else if id == b"data" {
            // A recorder that streams its output leaves the size as a placeholder.
            let present = file.len().saturating_sub(content);
            let length = if declared == 0 {
                present
            } else {
                declared.min(present)
            };
            return Some((length as f64) / f64::from(bytes_per_second?));
        }
        // Chunks are padded to an even length.
        at = content.checked_add(declared)?.checked_add(declared % 2)?;
    }
}

fn u32_le(file: &[u8], at: usize) -> Option<u32> {
    let bytes = file.get(at..at.checked_add(4)?)?;
    Some(u32::from_le_bytes(bytes.try_into().ok()?))
}

fn u32_be(file: &[u8], at: usize) -> Option<u32> {
    u32_le(file, at).map(u32::swap_bytes)
}

struct Mp3Frame {
    samples: u32,
    sample_rate: u32,
    bits_per_second: u32,
    /// Offset of an optional Xing header from the start of the frame.
    xing_offset: usize,
}

fn mp3_seconds(file: &[u8]) -> Option<f64> {
    let start = if file.get(..3)? == b"ID3" {
        // The tag size is stored seven bits to a byte.
        let size = file
            .get(6..10)?
            .iter()
            .fold(0_usize, |size, byte| (size << 7) | usize::from(byte & 0x7f));
        size.checked_add(10)?
    } else {
        0
    };
    let frame = mp3_frame(file.get(start..)?)?;
    // A variable bitrate file counts its frames in a header inside the first one.
    let xing = start + frame.xing_offset;
    if matches!(file.get(xing..xing + 4), Some(b"Xing" | b"Info"))
        && u32_be(file, xing + 4)? & 1 == 1
    {
        let frames = u32_be(file, xing + 8)?;
        let samples = f64::from(frames) * f64::from(frame.samples);
        return Some(samples / f64::from(frame.sample_rate));
    }
    let audio_bits = (file.len() - start) as f64 * 8.0;
    Some(audio_bits / f64::from(frame.bits_per_second))
}

fn mp3_frame(bytes: &[u8]) -> Option<Mp3Frame> {
    const V1_KBPS: [u32; 14] = [
        32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320,
    ];
    const V2_KBPS: [u32; 14] = [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
    const V1_SAMPLE_RATES: [u32; 3] = [44_100, 48_000, 32_000];

    let header = u32_be(bytes, 0)?;
    let is_layer_3 = (header >> 17) & 0b11 == 0b01;
    if header >> 21 != 0x7ff || !is_layer_3 {
        return None;
    }
    let version = (header >> 19) & 0b11;
    let is_v1 = version == 0b11;
    let rate_divisor = match version {
        0b11 => 1,
        0b10 => 2,
        0b00 => 4,
        _ => return None,
    };
    let kbps_index = usize::try_from((header >> 12) & 0b1111)
        .ok()?
        .checked_sub(1)?;
    let kbps = if is_v1 { V1_KBPS } else { V2_KBPS };
    let rate_index = usize::try_from((header >> 10) & 0b11).ok()?;
    let is_mono = (header >> 6) & 0b11 == 0b11;
    Some(Mp3Frame {
        samples: if is_v1 { 1152 } else { 576 },
        sample_rate: V1_SAMPLE_RATES.get(rate_index)? / rate_divisor,
        bits_per_second: kbps.get(kbps_index)? * 1000,
        xing_offset: match (is_v1, is_mono) {
            (true, false) => 36,
            (true, true) | (false, false) => 21,
            (false, true) => 13,
        },
    })
}

#[cfg(test)]
pub(super) fn silent_wav(seconds: u32) -> Vec<u8> {
    const RATE: u32 = 8_000;
    let data = usize::try_from(seconds * RATE * 2).unwrap_or_default();
    let mut file = b"RIFF\0\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0".to_vec();
    file.extend(RATE.to_le_bytes());
    file.extend((RATE * 2).to_le_bytes());
    file.extend(b"\x02\0\x10\0LIST\x03\0\0\0abc\0data");
    file.extend(u32::try_from(data).unwrap_or_default().to_le_bytes());
    file.resize(file.len() + data, 0);
    file
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn measures_wav_including_one_with_a_placeholder_size() {
        let mut file = silent_wav(3);
        assert_eq!(seconds(&file), Some(3.0));
        let size_at = file.len() - 48_000 - 4;
        for placeholder in [0_u32, u32::MAX] {
            file[size_at..size_at + 4].copy_from_slice(&placeholder.to_le_bytes());
            assert_eq!(seconds(&file), Some(3.0));
        }
        for end in 0..44 {
            assert_eq!(seconds(&file[..end]), None);
        }
    }

    #[test]
    fn measures_constant_and_variable_bitrate_mp3() {
        // MPEG-1 layer III, 128 kbit/s, 44.1 kHz, stereo.
        let mut file = b"ID3\x04\0\0\0\0\0\x05tag..\xff\xfb\x90\x00".to_vec();
        file.resize(15 + 32_000, 0);
        assert_eq!(seconds(&file), Some(2.0));
        file[15 + 36..15 + 48].copy_from_slice(b"Xing\0\0\0\x01\0\0\x01\x00");
        let expected = 256.0 * 1152.0 / 44_100.0;
        assert!(seconds(&file).is_some_and(|s| (s - expected).abs() < 1e-9));
    }

    #[test]
    fn does_not_guess_other_formats() {
        for file in [
            &b""[..],
            b"OggS\0\0\0\0\0\0\0\0",
            b"fLaC\0\0\0\0",
            b"\x1a\x45\xdf\xa3webm",
        ] {
            assert_eq!(seconds(file), None);
        }
    }
}
