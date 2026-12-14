# Use ScaleCAD in a browser

Open [ScaleCAD](https://scalecad.ai/) in your browser. The site, analysis worker and database run on hosted services. Docker Desktop can stay closed.

[See how ScaleCAD checks a part](https://scalecad.ai/#how-it-works) without an account or a file. To check your own design, [create an account](https://scalecad.ai/signup) or [sign in](https://scalecad.ai/login). Choose a file inside your workspace.

A local installation keeps its own accounts, CAD and analyses. Opening the hosted site leaves them in place. Only upload files you have permission to share with the hosted service.

## Check a proposed change

On an authorized pull request, open **Checks** and select **CI / Build Proof**. GitHub runs the build, migrations, browser journeys and image checks on disposable runners. Match the run to your commit. Each new push replaces an unfinished run on that pull request. Use synthetic fixtures on the runners. A passing check does not deploy a release.

## Optional self-hosting

Use the steps below only for a separate installation on a machine with enough memory for the containers and CAD jobs. The launchers still use the original ProofShape filename.

### 1. Install Docker

Install [Docker Desktop](https://www.docker.com/products/docker-desktop/) on macOS or Windows. On Linux use Docker Engine with the Compose plugin. Start Docker on the intended host.

### 2. Start the separate installation

From the repository folder, choose the launcher for that host.

- On Windows, open `start-proofshape.bat`.
- On macOS, open `start-proofshape.command`.
- On Linux, run `bash start-proofshape.sh`.

The first start builds the application and can take several minutes. When it finishes, open [the local app](http://localhost:3000). Keep the generated `.env` private. Use an isolated development host because the database and cache ports are published to the host.

### 3. Stop and restart

Run `docker compose stop` in the same folder to stop just this project and `docker compose start` to resume existing containers. Keep the Docker volumes and back up your data before upgrading. If a service fails, inspect `docker compose ps` and its logs privately. Remove credentials, customer details and links before sharing diagnostics.
