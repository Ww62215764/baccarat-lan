"""Pack the table's normal-speed Doubao recordings into its offline HTML entry."""
import argparse
import array
import base64
import json
import math
import re
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

import imageio_ffmpeg


RATE = 24000
FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()
ROOT = Path(__file__).with_name('baccarat-lan')


def pause(seconds):
    return array.array('h', [0]) * round(RATE*seconds)


def trim_room_tone(samples):
    window = RATE // 100
    levels = [math.sqrt(sum(x*x for x in samples[i:i+window])/window)
              for i in range(0, len(samples), window)]
    threshold = max(100, max(levels, default=0)*.022)
    voiced = [i for i, level in enumerate(levels) if level > threshold]
    if not voiced:
        raise ValueError('Silent recording')
    # Keep consonant onsets and soft word endings. Leave all internal pauses intact.
    return samples[max(0, voiced[0]-3)*window:(voiced[-1]+8)*window]


def recording(directory, name):
    raw = subprocess.check_output([FFMPEG, '-v', 'error', '-i', str(directory / f'baccarat606-{name}.mp3'),
                                   '-f', 's16le', '-ar', str(RATE), '-ac', '1', '-'])
    return trim_room_tone(array.array('h', raw))


def level_voice(samples):
    # Use a single gain for the entire phrase. Preserve its dynamics, pitch and timing.
    measure = subprocess.run([FFMPEG, '-hide_banner', '-nostats', '-f', 's16le', '-ar', str(RATE),
                              '-ac', '1', '-i', '-', '-af', 'loudnorm=I=-19:TP=-3:LRA=7:print_format=json',
                              '-f', 'null', '-'], input=samples.tobytes(), capture_output=True, check=True)
    stats = json.loads(re.search(rb'\{[^{}]+"input_i"[^{}]+\}', measure.stderr)[0])
    db = min(-19-float(stats['input_i']), -3-float(stats['input_tp']))
    gain = 10**(db/20)
    fade = RATE*.005
    return array.array('h', (round(x*gain*min(1, i/fade, (len(samples)-1-i)/fade))
                             for i, x in enumerate(samples)))


def deal_names(directory):
    # One connected take of “闲家庄家”. Split in the measured closure before 庄.
    samples = recording(directory, 'deal-linked')
    window = RATE // 200
    quiet = min(range(round(len(samples)*.41), round(len(samples)*.60), RATE//1000),
                key=lambda i: sum(x*x for x in samples[i:i+window]))
    if math.sqrt(sum(x*x for x in samples[quiet:quiet+window])/window) > 250:
        raise ValueError('No quiet boundary between the two deal names')
    cut = quiet + window//2
    return trim_room_tone(samples[:cut]), trim_room_tone(samples[cut:])


def read_clips(directory):
    clips = {key: recording(directory, key) for key in
             'open peel-p third-p third-b win-p tie shoe pair-p pair-b lucky-2 lucky-3'.split()}
    clips['tail'] = recording(directory, 'tail-short')
    clips['closed'] = recording(directory, 'close-calm')
    clips['pairs'] = recording(directory, 'pairs-line')
    clips['peel-b'] = recording(directory, 'peel-b-line')
    clips['deal-p'], clips['deal-b'] = deal_names(directory)

    def whole_or_joined(key, first, second):
        if (directory / f'baccarat606-{key}.mp3').is_file():
            return recording(directory, key)
        return recording(directory, first) + pause(.045) + recording(directory, second)

    clips['win-b'] = whole_or_joined('win-b-line', 'who-b', 'part-win')
    for side in ('p', 'b'):
        for score in [*('pip-'+str(n) for n in range(10)), 'natural-8', 'natural-9']:
            key = f'score-{side}-{score}'
            take = f'score-{side}-two' if score == 'pip-2' else key
            clips[key] = whole_or_joined(take, 'who-'+side, score)
    return {key: level_voice(samples) for key, samples in clips.items()}


def encode(samples, path):
    subprocess.run([FFMPEG, '-y', '-v', 'error', '-f', 's16le', '-ar', str(RATE), '-ac', '1',
                    '-i', '-', '-c:a', 'libmp3lame', '-b:a', '96k', str(path)],
                   input=samples.tobytes(), check=True)


def preview(clips, path):
    # The first passage is the actual seal-to-deal timeline; the remainder covers every voice cue.
    samples = array.array('h', clips['closed'])
    for i, key in enumerate(['deal-p', 'deal-b', 'deal-p', 'deal-b']):
        samples.extend(pause(max(.26 if i == 0 else .085, 1.54+.72*i-len(samples)/RATE)))
        samples.extend(clips[key])
    lines = [
        ['score-p-pip-4', 'score-b-pip-6', 'win-b', 'pairs', 'lucky-2'],
        ['score-p-pip-5', 'score-b-pip-6', 'win-b', 'pairs', 'lucky-3'],
        ['score-p-natural-9', 'score-b-natural-8', 'win-p', 'pair-p'],
        ['score-p-pip-8', 'score-b-pip-8', 'tie', 'pair-b'],
        ['open'], ['peel-p'], ['peel-b'], ['third-p'], ['third-b'], ['tail'], ['shoe']]
    heard = {'closed', 'deal-p', 'deal-b'}
    for line in lines:
        samples.extend(pause(.55))
        for key in line:
            samples.extend(clips[key])
            samples.extend(pause(.14))
            heard.add(key)
    for key in sorted(clips.keys()-heard):
        samples.extend(clips[key])
        samples.extend(pause(.25))
    encode(samples, path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('download_dir', type=Path)
    parser.add_argument('--preview', type=Path)
    args = parser.parse_args()
    clips = read_clips(args.download_dir)
    if args.preview:
        preview(clips, args.preview)
    bank = array.array('h')
    offsets = {}
    for name, samples in sorted(clips.items()):
        offsets[name] = [round(len(bank)/RATE, 5), round(len(samples)/RATE, 5)]
        bank.extend(samples)
        bank.extend(pause(.12))
    with TemporaryDirectory() as temp:
        path = Path(temp) / 'voice.mp3'
        encode(bank, path)
        packed = json.dumps({'clips': offsets, 'mp3': base64.b64encode(path.read_bytes()).decode()},
                            separators=(',', ':'))
    page = ROOT / 'index.html'
    html, replaced = re.subn(r'(<script type="application/json" id="table-voice">).*?(</script>)',
                             lambda m: m[1]+packed+m[2], page.read_text(encoding='utf-8'), flags=re.S)
    if replaced != 1:
        raise ValueError('Expected one embedded voice bank')
    # The live LAN server reads this file on each request.
    new_page = page.with_suffix('.html.new')
    new_page.write_text(html, encoding='utf-8')
    new_page.replace(page)


if __name__ == '__main__':
    main()
