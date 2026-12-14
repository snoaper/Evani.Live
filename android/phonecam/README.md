# Android camera helper

Evani Live can use an Android 12 or newer phone as a camera and microphone over USB. The studio copies the helper via Android Debug Bridge and runs it as the shell user on the phone. No Android app is installed.

From the repository root, run `node android/phonecam/build.mjs` with a JDK 21 and Android SDK configured. The script compiles Java, builds the DEX with D8 and writes the JAR and its SHA-256 metadata into `plugins/evani-live/assets`. The desktop side lives in `src/main/phoneCam.ts`.

Parts of CameraStream.java and Workarounds.java are adapted from [scrcpy](https://github.com/Genymobile/scrcpy) under [Apache-2.0](LICENSE-scrcpy). Their source headers identify the changes and copyright holders.
