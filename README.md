# GP Appointments Tracker

Shows a GP practice how many appointments are left today, shared live between everyone's computers. It runs as a private website on Cloudflare's free plan, and as a Windows app.

- Live count with small pop-out windows that stay on top of other programs
- Daily and monthly figures against targets, with images to paste into Teams
- Voice control ("EA minus one", "how many appointments?"), worked out on your own computer
- Several practices, each with its own figures

It holds counts only, never patient details.

## Install the website

You need [Node.js](https://nodejs.org) and a free [Cloudflare](https://dash.cloudflare.com/sign-up) account. Run these in the project folder.

1. Install the tools and copy the example settings:

   ```
   npm install
   copy data\sites.example.js data\sites.js
   copy wrangler.example.toml wrangler.toml
   ```

2. Download [`ggml-base.en-q5_1.bin`](https://huggingface.co/ggerganov/whisper.cpp/tree/main) (57 MB, for voice) into a new folder called `voice-model`.

3. Put your practices and site address in `data/sites.js`.

4. Create the database, then put its name and ID, and your project's name, in `wrangler.toml`:

   ```
   npx wrangler login
   npx wrangler d1 create your-database
   ```

5. Set up the tables, the site and its password:

   ```
   npx wrangler d1 execute your-database --remote --file schema.sql
   npx wrangler pages project create your-project --production-branch main
   npx wrangler pages secret put SITE_PASSWORD --project-name your-project
   ```

6. Publish, now and after any change:

   ```
   npm run deploy
   ```

Everyone signs in with the one password, so make it a long one.

## Build the Windows app (optional)

You need [Rust](https://rustup.rs), Visual Studio's C++ tools and Python 3.11.

```
py -3.11 -m venv .build-tools
.build-tools\Scripts\python -m pip install cmake libclang
npm run app
```

The installer appears in `src-tauri/target/release/bundle/nsis`. To offer it on the website's Data page, copy it to the folder above this one as `AppointmentsTrackerSetup.exe` and publish again.

## Credits

Voice uses [whisper.cpp](https://github.com/ggml-org/whisper.cpp) (MIT licence).
