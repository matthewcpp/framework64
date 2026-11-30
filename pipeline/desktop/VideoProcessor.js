const Util = require("../Util");

const path = require("path");
const util = require("util");
const execFile = util.promisify(require('child_process').execFile);

/** Encodes videos into MPEG-1 video / MP2 audio program streams for playback with pl_mpeg.
 * All encoding is performed with ffmpeg running in a docker container.
 */
class DesktopVideoProcessor {
    _environment;

    static dockerImage = "matthewcpp/framework64_ffmpeg_encode";

    /** Audio must be encoded at this rate in order to match the desktop audio mixer. */
    static audioSampleRate = 44100;

    /** MPEG-1 only supports a fixed set of frame rates. */
    static supportedFrameRates = new Map([
        [23.976, "24000/1001"],
        [24, "24"],
        [25, "25"],
        [29.97, "30000/1001"],
        [30, "30"],
        [50, "50"],
        [59.94, "60000/1001"],
        [60, "60"],
    ]);

    constructor(environment) {
        this._environment = environment;
    }

    async process(video) {
        const sourceFile = path.resolve(this._environment.assetDirectory, video.src);
        const sourceDir = path.dirname(sourceFile);
        const destDir = path.resolve(this._environment.outputDirectory);

        const videoName = (!!video.name) ? video.name : path.basename(video.src, path.extname(video.src));
        const destFile = `${Util.safeDefineName(videoName)}.mpg`;

        const encodeArgs = [
            "-y", "-loglevel", "error",
            "-i", path.posix.join("/src", path.basename(sourceFile)),
        ];

        if (video.hasOwnProperty("width") || video.hasOwnProperty("height")) {
            const width = video.hasOwnProperty("width") ? video.width : -2;
            const height = video.hasOwnProperty("height") ? video.height : -2;
            encodeArgs.push("-vf", `scale=${width}:${height}`);
        }

        if (video.hasOwnProperty("fps")) {
            if (!DesktopVideoProcessor.supportedFrameRates.has(video.fps)) {
                const supported = Array.from(DesktopVideoProcessor.supportedFrameRates.keys()).join(", ");
                throw new Error(`Video ${video.src}: unsupported fps: ${video.fps}. Supported values are: ${supported}`);
            }

            encodeArgs.push("-r", DesktopVideoProcessor.supportedFrameRates.get(video.fps));
        }

        encodeArgs.push(
            "-c:v", "mpeg1video", "-q:v", "4",
            "-c:a", "mp2", "-b:a", "192k", "-ar", DesktopVideoProcessor.audioSampleRate.toString(), "-ac", "2",
            "-f", "mpeg",
            path.posix.join("/dest", destFile)
        );

        const dockerArgs = [
            "run", "--rm",
            "--mount", `type=bind,source=${sourceDir},target=/src`,
            "--mount", `type=bind,source=${destDir},target=/dest`,
            DesktopVideoProcessor.dockerImage,
            ...encodeArgs
        ];

        try {
            await execFile("docker", dockerArgs);
        }
        catch (e) {
            throw new Error(`Video ${video.src}: encoding failed: ${e.stderr ? e.stderr : e.message}`);
        }

        this._environment.assetBundle.addVideo(path.join(destDir, destFile), videoName);
    }
};

module.exports = DesktopVideoProcessor;
