# TerraGrade flood AI

A small Python server that marks water on a Sentinel-2 picture with
[Prithvi-EO-2.0 300M, fine-tuned on Sen1Floods11](https://huggingface.co/ibm-nasa-geospatial/Prithvi-EO-2.0-300M-TL-Sen1Floods11)
(IBM and NASA, Apache 2.0). The Flood tab uses it when you choose **Mark water with: AI (Prithvi)**. The site works
without it; the choice only shows when the site is built with a server address.

## How good is it?

Scored on the 90 hand-labelled test pictures of [Sen1Floods11](https://github.com/cloudtostreet/Sen1Floods11) (10
countries, not used to train the model), against the simple test (MNDWI above 0) on the same pixels:

| | Simple test | AI |
|---|---|---|
| Overlap with the hand-drawn water (IoU), all | 0.65 | **0.82** |
| Same, 14 pictures from India | 0.71 | **0.88** |
| Of what it calls water, how much is water | 68% | **92%** |
| Of the real water, how much it finds | **95%** | 88% |

So its strength is **not calling dry ground water**: it drops 87% of the simple test's false water. It is not a sure way
to find flooded crops. Of the water the simple test misses it finds 43% overall but only 16% in the Indian pictures, and
in Ghana and Pakistan it found less water than the simple test. Flooding under a thick crop is hidden from both.

## How it works

`GET /water?scene=S2A_43REP_20230731_0_L2A&box=west,south,east,north` (box in the picture's own UTM metres, at most
12 km on a side) returns the % chance of water for each 10 m pixel.

1. The app names a picture by its L2A copy on AWS. The model was trained on raw L1C pictures, so the server finds the same
   pass in Google's public L1C archive (free, no login) and reads six bands over the box. With L2A the model found only
   61-73% of the water instead of 85-90% (20 pictures, USA and Spain).
2. The model sees 5.12 km at a time; bigger areas are read in overlapping pieces and blended.
3. The app adds cloud and cloud shadow from the picture's own classes, because the model does not know cloud.

About 30 seconds a picture on 4 cores, most of it reading the raw picture. It needs about 4 GB of memory while running
and no graphics card. Answers are kept until the server stops.

## Set it up

### On your own computer (free)

With [Docker](https://docs.docker.com/get-docker/) and Node, from the repo folder:

```bash
docker build -t flood-ai flood-ai        # downloads about 3 GB the first time
docker run --rm -p 7860:7860 flood-ai
VITE_FLOOD_AI=http://localhost:7860 npm run dev    # in a second terminal, then open http://localhost:5173
```

### On Google Cloud Run (for the live site)

It sleeps when nobody uses it. Google asks for a card, but the monthly free allowance (180,000 vCPU-seconds, 360,000
GiB-seconds) covers a few hundred uses; keeping the image stored costs some cents a month.

1. Make a project at https://console.cloud.google.com and turn on billing.
2. Open **Cloud Shell** (the `>_` button at the top right) and run:

   ```bash
   git clone https://github.com/virupakshshinde-blip/TerraGrade && cd TerraGrade
   gcloud run deploy flood-ai --source flood-ai --region asia-south1 --cpu 4 --memory 8Gi \
     --timeout 600 --max-instances 1 --allow-unauthenticated
   ```

   It prints an address like `https://flood-ai-....run.app`. Open `<address>/health`: it should say `"ok":true`.
3. In the GitHub repo: Settings > Secrets and variables > Actions > **Variables** > New repository variable
   `FLOOD_AI_URL` = that address. Then Actions > **Test and deploy to GitHub Pages** > Run workflow.

`--max-instances 1` keeps the cost bounded if someone else finds the address. A budget alert in Billing is a good idea too.

Hugging Face Spaces also runs this Dockerfile, but making a Docker Space needs their paid PRO plan.

## Settings

| Variable | Meaning |
|---|---|
| `ALLOWED_ORIGINS` | Sites whose pages may read the answers, separated by commas. Default: the live site and localhost |
| `CHECKPOINT_PATH` | Use a model file already on disk |
| `PORT` | Default 7860 |

## Tests

`python -m pytest tests` (no model or network needed). GitHub also builds the image and runs it on the 31 July 2023 Ghaggar
flood on every pull request that changes this folder.
