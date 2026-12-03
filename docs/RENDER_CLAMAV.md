# Registration proof scanning on Render

The API queues uploaded IDs and documents for a ClamAV safety scan. The API container and local Docker run on different machines. A Render API configured with an empty scanner host defaults to its own loopback address.

1. Create a [Render Private Service](https://render.com/docs/private-services) from the repository in the same workspace, region, and private network as the API. Use the Docker runtime, root directory `deploy/clamav`, Dockerfile path `./Dockerfile`, and Docker build context `.`. Select a plan with at least 3 GiB RAM, preferably 4 GiB. Leave the Docker Command at its default. [ClamAV memory guidance](https://docs.clamav.net/manual/Installing/Docker.html)
2. Check the scanner logs for successful signature loading and clamd startup. Copy the hostname from the private service's **Connect** panel.
3. In the API service's **Environment** panel, set `REGISTRATION_CLAMD_HOST` to the internal hostname alone and `REGISTRATION_CLAMD_PORT` to `3310`. Keep the same proof encryption key used for pending uploads. Save and deploy. [Render private network](https://render.com/docs/private-network)
4. Open Registration Requests and allow the queue to retry. A previously deferred request can wait up to five minutes between attempts. Verify an existing pending request and a fresh test upload. The API log entry `Registration proof scan deferred` shows the reason code and retry delay on builds with the logging update.

If the code is `REGISTRATION_CLAMD_UNAVAILABLE`, check scanner readiness, the internal hostname and port, and the two services' private-network settings. If it is `REGISTRATION_PROOF_DECRYPT_FAILED`, check whether the proof was encrypted under a different key. Keep TCP port 3310 inside the private network because clamd TCP has no built-in authentication or encryption.
