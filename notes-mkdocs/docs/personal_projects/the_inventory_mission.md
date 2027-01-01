---
template: project.html
planet: green
heading: The Inventory Mission
tagline: A Python script that finds anything public in one Azure resource group and posts it to Discord.
hide:
  - navigation
tags:
  - Microsoft Azure
  - Cybersecurity
  - Infrastructure as Code
  - Python
  - Compute
  - Cloud
---

# The Inventory Mission

In this capstone I build a Python script, running as an Azure Function, that looks at everything in one Azure resource group, flags anything public to the internet, and posts what it finds to Discord.

The quick version of the setup: an Azure Function (Python, Flex Consumption) runs as a user-assigned managed identity with a custom `*/read` role and asks Azure Resource Graph for every resource in the group. The Discord webhook lives in Key Vault. Logs go to App Insights.

This page is the story of how I built it, including all the times I stopped and asked "wait, why?"

## Thought Process

### Doing Extra Shit aka ✨Terraform✨

Building out the infrastructure was not included in the capstone, but I still wanted to do it so I can get my brain juices flowing. I thought about using Bicep but eh.

#### 1. Building the infrastructure

Building out the infrastructure was not time-consuming (an hour on Adderall). I used the Terraform registry for any modules/examples I could reuse (work smarter not harder). I needed a Key Vault to hold my Discord webhook URL, a managed identity for my Azure Function, the Azure Function itself, a storage account and blob container for my function runtime, a bunch of pre-reqs, and the public container was going to be deployed via the portal.

First surprise: the provider block needs `features {}` even when it's empty. The azurerm provider just won't run without it. It's where you change how the provider behaves (like whether Terraform purges a soft-deleted Key Vault on `destroy`), and leaving it empty means "use the defaults." ([features block](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/guides/features-block))

Then there's the identity. I think of the managed identity as an employee badge. I made the badge (`azurerm_user_assigned_identity`) and gave it permissions with my role assignments, but making a badge doesn't hand it to anyone. Without an `identity` block, the function app walks around with no badge, and every door (Key Vault, storage, my resource group) says "who are you?" The `identity` block is me handing the badge to the function, so when my code asks Azure for access, it shows up as that identity.

```hcl
identity {
  type         = "UserAssigned"
  identity_ids = [azurerm_user_assigned_identity.inventory-mission-managed-identity.id]
}
```

Those square brackets tripped me up, because the registry example on the Flex Consumption page doesn't use a user-assigned identity and never shows them. `[ ]` means "a list." One function app can carry more than one badge, so `identity_ids` is always a list, even with one item in it (a shopping list with one thing on it is still a list). The Argument Reference spells it out: "a list of User Assigned Managed Identity IDs." ([function_app_flex_consumption](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/function_app_flex_consumption))

On the Key Vault, I left purge protection off, because this is a lab. With it on, a deleted vault can't be wiped for good until the retention period ends (7 days for me), so after `terraform destroy` the vault name stays locked and my next `apply` fails. In production you'd want it on, so nobody (attacker or sleepy admin) can permanently destroy your secrets. And once you turn it on, you can never turn it off. ([Key Vault soft-delete](https://learn.microsoft.com/azure/key-vault/general/soft-delete-overview))

For logging, I almost added `azurerm_log_analytics_storage_insights` too. Turns out I didn't need it. That resource tells Log Analytics to read logs already sitting in a storage account, which is an older way to collect logs, and my function sends logs straight to App Insights. All I needed was App Insights with `workspace_id` pointing at the workspace (the workspace's resource `.id`, not its GUID), plus `application_insights_connection_string` in the function's `site_config`. Creating App Insights alone does nothing. Until the function knows the connection string, it just sits there empty. ([Workspace-based App Insights](https://learn.microsoft.com/azure/azure-monitor/app/create-workspace-resource))

And all of that data goes to my Sentinel workspace. That was a deliberate call, which is why I used a `data` block to look up the workspace I already have instead of creating a new one with Terraform.

#### 2. Why no modules?

Why not break the Terraform into modules like I did in this [project](https://github.com/ArtistYay/azure-appsec-pipeline), or give resources their own file? Well I'm lazy and this is extraness for a project. Maybe in the future I will but...no.

#### 3. Giving myself Secrets Officer

In order for me to write the Discord webhook URL to the Key Vault (since I enabled RBAC on it), I myself needed permissions too, so I had to assign the `Key Vault Secrets Officer` role to myself.

The function needs Key Vault access too, and my first instinct was to just add it to my custom role. That's a bad idea, and here's what clicked for me: the role definition is the *what*, and the role assignment is the *where*. One assignment has one scope. If I put `getSecret` in my custom role and assign it to the resource group, the function can read every secret in every vault in that group. So the function gets the built-in Key Vault Secrets User role, assigned to just my vault. Every role assignment answers three questions: who (`principal_id`), what (`role_definition_name`), and where (`scope`). ([Key Vault RBAC guide](https://learn.microsoft.com/azure/key-vault/general/rbac-guide))

While building the custom role I kept wondering where names like `Microsoft.Compute/virtualMachines/read` even come from. Microsoft publishes all of them. The [resource provider operations](https://learn.microsoft.com/azure/role-based-access-control/resource-provider-operations) page lists every action for every service, the [custom roles](https://learn.microsoft.com/azure/role-based-access-control/custom-roles) page shows how the role JSON is laid out, and `az provider operation show --namespace Microsoft.Compute` gets you the same list from the CLI. I ended up using `*/read` scoped to the resource group. It reads config but doesn't include actions like `listKeys/action`, so it can't pull storage keys or app secrets.

Order matters here too. Terraform figures out build order from references: if resource B mentions resource A, A gets built first. But two of my resources need something they never reference. The secret needs my Secrets Officer role before Terraform writes it, and the function app needs its Storage Blob Data role before it starts. So both get a `depends_on`, which tells Terraform the order directly (it takes the resource itself, not `.id`). Same reason I use `azurerm_resource_group.rg-inventory-mission.name` instead of `var.resource_group_name`: a variable is just a string, so Terraform has no idea the resource group has to exist first. Even with all that, the first `apply` can still throw a 403, because new role assignments take a minute or two to spread across Azure. Run `apply` again and move on.

The last thing I wanted was the webhook sitting in `terraform.tfstate`. The fix is a write-only argument: Terraform sends the value to Azure and never saves it in state. It needs Terraform 1.11 or newer. ([key_vault_secret](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/resources/key_vault_secret))

```hcl
variable "key_vault_secret_value" {
  type      = string
  sensitive = true # hides it in terminal output
  ephemeral = true # keeps it out of state and saved plans
}

resource "azurerm_key_vault_secret" "inventory-mission-secret" {
  name             = var.key_vault_secret_name
  key_vault_id     = azurerm_key_vault.kv-inventory-mission.id
  value_wo         = var.key_vault_secret_value
  value_wo_version = var.key_vault_secret_version # bump this when the URL changes
}
```

Since Terraform can't see a write-only value, it won't notice if I change the URL, so updating it means changing the URL and bumping `value_wo_version`. One catch: I put the URL in a `.tfvars` file. That keeps it out of state, but it's still plain text on my laptop. I moved the problem, I didn't remove it. So `*.tfvars` and `*.tfstate*` went in `.gitignore` before the first commit.

#### 4. The game plan

So the game plan was simple: use the registry to get what's needed (resources, data, etc.), then spam `fmt` and `validate` on the template (if I didn't know something I googled), and lastly run checkov (I know that's not enough) to see if there are any security gaps. (Everything you need installed to follow along is in the README's prerequisites.)

#### 5. Checkov findings

Checkov flagged a bunch of findings, but three (CKV_AZURE_114, CKV_AZURE_189, CKV_AZURE_59) stuck out to me. CKV_AZURE_114 was very vague on what the content types are, even when reading [these](https://aquasecurity.github.io/tfsec/v1.0.0/checks/azure/keyvault/content-type-for-secret/) docs, so I went with the closest thing to true.

#### 6. First apply: role errors

Ran `terraform apply` and everything was peachy....lol nah I'm jk. Looks like my Security Admin account that I'm running `terraform apply` with does not have the rights to create a custom role and assign it to resources, so I had to give the account `User Access Administrator` at the resource group level, ran `apply` again and got another error...

All four of those 403s were `roleDefinitions/write` or `roleAssignments/write`. Security Admin manages security settings, but it can't create roles or hand them out. Global Admin wouldn't have helped either, because that's an Entra ID role and Azure RBAC is a whole separate system. User Access Administrator scoped to the resource group covers both and nothing else. Owner would work too, but that's way more power than I need. After assigning it: `az logout`, `az login`, `apply`. ([User Access Administrator](https://learn.microsoft.com/azure/role-based-access-control/built-in-roles/privileged#user-access-administrator))

#### 7. Second apply: Key Vault blocked me

Remember that checkov finding (CKV_AZURE_189) where I disabled public access on the Key Vault? Well, it blocked me. I'm writing the secret from my laptop over the internet, so the vault rejected my request with a `ForbiddenByConnection` 403. I ended up turning public access back on and skipping the check, because I was NOT going to pay for a private endpoint.

What confused me was that I was logged in with `az login`. But Key Vault checks two things, and both have to pass:

1. Who are you? (`az login` plus your RBAC role.) I passed.
2. Where are you calling from? (The network firewall.) I failed, because my laptop is on the public internet and I'd just closed that door.

Being logged in only answers #1. The firewall says no before it ever checks who I am. My function would've hit the same wall, since Azure Functions aren't on Key Vault's trusted services list and can't skip the firewall. Doing it properly means a VNet, a private endpoint, and VNet integration on the function. That's a whole project (and money). So this is a known gap I chose to accept, with RBAC as the main control. ([Key Vault network security](https://learn.microsoft.com/azure/key-vault/general/network-security), [trusted services](https://learn.microsoft.com/azure/key-vault/general/overview-vnet-service-endpoints#trusted-services))

With public access back on, `apply` finally went through and everything deployed:

![SMELL WHAT THE ROCK IS COOKING](../images/evidence_that_its_works.png)

#### 8. Destroy error

Another error hit when I tried to delete the resource group. App Insights created a smart detection rule and action group by default, so be wary of that. You can set [`prevent_deletion_if_contains_resources`](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs/guides/features-block) to false to combat that.

```hcl
provider "azurerm" {
  features {
    resource_group {
      prevent_deletion_if_contains_resources = false
    }
  }
}
```

That flag means "delete everything in here, no questions asked." Fine for a throwaway resource group. Scary anywhere else.

### ✨Python✨

#### 9. Pseudocode first

My worst enemy at times... First thing I did was create the script and add comments for pseudocode. I wanted to make sure I knew what I wanted to do, then translate it into code.

Writing it out made me realize I hadn't really defined "public-facing." It's actually two separate questions, and the function should check both:

- Network: can the internet reach it? For Storage and Key Vault, that's whether public network access is on and whether the firewall defaults to Allow.
- Login: can someone get in without signing in? Storage, yes, if anonymous blob access is allowed. Key Vault, never, it always needs a login.

I first thought public storage meant "anyone with a Microsoft account." Wrong. Anonymous blob access means anyone with no account at all. So a vault can be reachable but still locked, while a storage account can be reachable *and* unlocked.

I also went looking for a list of every Azure service that can be public-facing. There isn't one official list. The closest thing is the [Private Link availability page](https://learn.microsoft.com/azure/private-link/availability), since pretty much anything that can take a private endpoint has a public endpoint by default. It only covers PaaS though, so stuff exposed through a Public IP (VMs, Load Balancer, Azure Firewall, Bastion, VPN Gateway) isn't on it. That's a big reason I ended up on Resource Graph (more on that next): I don't have to know every type ahead of time to see it. What I *do* have to know is what "public" means for each type, so `is_public()` starts with the ones in my resource group (Storage, Key Vault, the Function App) and grows from there. (Idea sprawl is real.)

#### 10. Setting up the venv

Next, I set up a Python virtual environment. To be honest, I created it earlier, during the Terraform work, because I needed it to run Checkov. Then I went looking for one SDK package that reads every resource. There isn't one. Each service has its own management package (`azure-mgmt-storage`, `azure-mgmt-keyvault`, `azure-mgmt-web` and so on), so checking everything that way means a new package, a new client and new code for every type.

At first I went with per-service packages anyway, because Azure Resource Graph [isn't always up to date](https://learn.microsoft.com/en-us/azure/governance/resource-graph/overview#how-resource-graph-is-kept-current). It updates a short time after a resource changes, and I liked the idea of reading live settings straight from each service. Then I narrowed the script down to three types and realized I'd changed the mission. The goal is anything public in the resource group, not three things I picked. So I switched to Resource Graph: one package, one KQL query, every resource type. The tradeoff I'm accepting is that the data can lag a little behind a change. ([Resource Graph Python quickstart](https://learn.microsoft.com/azure/governance/resource-graph/first-query-python))

That decision also settled my role question. Resource Graph only returns resources the identity is allowed to read ([permissions](https://learn.microsoft.com/azure/governance/resource-graph/overview#permissions-in-azure-resource-graph)), so `*/read` on the resource group is exactly what it needs. A narrower role would quietly hide resource types from the scan.

My first `requirements.txt` came from `pip freeze` and had 100+ lines. I work on both macOS and Windows, and my venv is my local toolbox, with checkov, pytest, and the function's packages all mixed together, and `pip freeze` dumps all of it (mostly checkov's helpers like boto3, docker and GitPython). It even grabbed `pywin32` from my Windows machine, which is Windows-only and would break the deploy, because Flex Consumption runs on Linux. So I rewrote it by hand with only what the code imports, and pip pulls in the rest by itself.

```
azure-functions==2.4.0
azure-identity==1.27.1
azure-mgmt-resourcegraph==8.0.1
azure-keyvault-secrets==4.12.0
requests==2.34.2
```

Dev tools (pytest, checkov) stay out of it, or Azure installs them for no reason. On any machine I go the other way and build the venv from the file:

```bash
# macOS
python3 -m venv .venv
source .venv/bin/activate
```

```powershell
# Windows (PowerShell)
py -m venv .venv
.venv\Scripts\Activate.ps1
```

Then the same two lines on both:

```bash
pip install -r function/requirements.txt
pip install pytest checkov
```

Then I wondered how that file even gets to the function. I assumed Terraform handled it. Nope. Terraform builds the empty function app, like building a house. The code is the furniture, and it moves in with a separate deploy step:

```bash
cd function
func azure functionapp publish <function-app-name>
```

That zips the folder I'm in and sends it to Azure, and Azure installs `requirements.txt` during the build. The Microsoft docs show `function_app.py`, `host.json` and `requirements.txt` at the project root because they assume the repo is only the function. Mine also has Terraform, so the same layout goes one level down. ([folder structure](https://learn.microsoft.com/azure/azure-functions/functions-reference-python#folder-structure))

```
DSB-Capstones/
├── terraform/            # builds the house
└── function/             # the furniture, this is what gets deployed
    ├── function_app.py
    ├── host.json
    ├── requirements.txt
    └── tests/
```

I also wanted unit tests before deploying, which means splitting the code in two. The trigger (`function_app.py`) is a thin wrapper that runs on the timer and calls the logic. The logic is plain Python: "given a resource, is it public?" and "build the Discord message." I test the logic with `pytest` using fake resource data, no Azure needed. As for tests first or script first, I'm doing neither, really: write one small function like `is_public(resource)`, write 2 or 3 tests for it right away (public storage account, private one, one with no network setting), then move on. ([Python Functions guide](https://learn.microsoft.com/azure/azure-functions/functions-reference-python), [Real Python: pytest](https://realpython.com/pytest-python-testing/), [unittest.mock](https://docs.python.org/3/library/unittest.mock.html))

### ✨Logging✨ (aka my rabbit hole)

#### 11. The logging rabbit hole

While reading my pseudocode I asked myself, "how will a script know it made an API call to Azure?" Cue the rabbit hole. DuckDuckGo, a dev.to article about something totally different, the [Azure SDK logging docs](https://learn.microsoft.com/azure/developer/python/sdk/azure-sdk-logging), Google's AI answer, Python's [handler docs](https://docs.python.org/3/library/logging.html#handler-objects), and then I almost tried to use the Azure Monitor Ingestion library as my log handler. Turns out I already had the answer the whole time: App Insights.

My code never sends logs anywhere itself. It just logs, and the platform handles delivery:

1. My Python code runs in a Python worker process, next to the Functions host.
2. The worker picks up every record from Python's normal `logging` and passes it to the host.
3. The host sees the `APPLICATIONINSIGHTS_CONNECTION_STRING` app setting (the one Terraform set) and forwards the logs to App Insights.
4. App Insights is workspace-based, so they land in the `AppTraces` table in my workspace.

([Monitor Azure Functions](https://learn.microsoft.com/azure/azure-functions/functions-monitoring), [Python logging in Functions](https://learn.microsoft.com/azure/azure-functions/functions-reference-python#logging-and-monitoring), [custom application logs](https://learn.microsoft.com/azure/azure-functions/configure-monitoring#custom-application-logs))

That's why the Ingestion library was overkill. It's built for sending data into custom tables through a Data Collection Rule, which means a second pipeline, another role, and more Terraform, just to do what App Insights already does for free.

The other thing I found in the rabbit hole was `logging_enable=True`, and I'm glad I didn't use it. It logs full request and response bodies, and my Key Vault response body *is* the Discord webhook. Auth headers get redacted by default, but bodies don't. So it stays off, and my rule for logging is: never log the webhook URL, secret values, or tokens. Resource names and status codes are fine.

#### 12. The helper function

My "log each API call" helper ended up tiny:

```python
import logging

def log_each_api_call(service: str, action: str, resource: str, status: str):
    logging.info("api_call service=%s action=%s resource=%s status=%s",
                 service, action, resource, status)
```

**Where the four names come from.** I made them up. No doc gives you `service`, `action`, `resource` and `status`. I picked them by asking one question: if someone looks into this later, what do they need to know? Which service, what action, on what thing, and did it work. I can add or remove names whenever I want.

**What logging actually writes.** Just one line of text. Logging has no idea what a "field" is. It takes my sentence and drops each value into the next `%s`, in order, like filling in blanks on a form. The `service=` parts are just words I typed. The output looks like this:

```
api_call service=resourcegraph action=query resource=rg-inventory-mission status=ok
```

If you don't want to just take that on faith, test it locally. Three lines, no Azure:

```python
import logging
logging.basicConfig(level=logging.INFO)
logging.info("api_call service=%s action=%s", "storage", "list")
```

You'll see one line printed, with `storage` and `list` dropped into the blanks. That's exactly what App Insights gets. ([Logging HOWTO: logging variable data](https://docs.python.org/3/howto/logging.html#logging-variable-data))

Why `%s` instead of an f-string? Python only fills in the blanks if the log actually gets written, so it skips the work when it doesn't. ([Python docs](https://docs.python.org/3/howto/logging.html#optimization))

**How I get columns back in Sentinel.** Sentinel doesn't split anything for me. The whole line lands in one column called `Message` in the `AppTraces` table ([AppTraces reference](https://learn.microsoft.com/azure/azure-monitor/reference/tables/apptraces)). KQL's [`parse`](https://learn.microsoft.com/kusto/query/parse-operator) cuts it back into pieces, using the `service=`, `action=` labels as the cut marks:

```kql
AppTraces
| where Message startswith "api_call"
| parse Message with * "service=" service " action=" action " resource=" resource " status=" status
| project TimeGenerated, service, action, resource, status
```

Without `parse`, I'd just see the sentence. With it, I get four columns.

(There's a fancier way to send real fields, `extra={...}`, but Microsoft only documents it for the [OpenTelemetry setup](https://learn.microsoft.com/azure/azure-monitor/app/opentelemetry-add-modify#modify-telemetry), not the default one I'm using. That's a "later" upgrade.)

**Logging doesn't catch anything by itself.** It only writes when I tell it to. My helper doesn't "see" the API call. I call it myself, on the line right after each API call, and hand it the details.

So it only logs the spots where I put that line.

### Resources

1. https://pypi.org/project/azure-identity/1.27.1/
2. [Connect to Azure services in app code](https://learn.microsoft.com/en-us/azure/app-service/overview-managed-identity?tabs=portal%2Cpython#connect-to-azure-services-in-app-code)
3. [ManagedIdentityCredential Class example](https://learn.microsoft.com/en-us/python/api/azure-identity/azure.identity.managedidentitycredential?view=azure-python#examples)
4. [Credential chains in the Azure Identity library for Python](https://learn.microsoft.com/en-us/azure/developer/python/sdk/authentication/credential-chains?tabs=dac#defaultazurecredential-overview)
5. [Authenticate to Azure services from your app](https://learn.microsoft.com/en-us/azure/developer/python/sdk/authentication/local-development-service-principal?tabs=azure-portal%2Cwindows#authenticate-to-azure-services-from-your-app)
6. [Azure Functions developer reference guide for Python apps folder structure](https://learn.microsoft.com/en-us/azure/azure-functions/functions-reference-python?pivots=python-mode-decorators#folder-structure-1)
7. https://pypi.org/project/requests/
8. [Monitor executions in Azure Functions](https://learn.microsoft.com/en-us/azure/azure-functions/functions-monitoring)
9. [Configure logging in the Azure libraries for Python](https://learn.microsoft.com/en-us/azure/developer/python/sdk/azure-sdk-logging)
10. [Logging Optimization](https://docs.python.org/3/howto/logging.html#optimization)
11. [Azure resource provider operations](https://learn.microsoft.com/azure/role-based-access-control/resource-provider-operations)
12. [Key Vault network security](https://learn.microsoft.com/azure/key-vault/general/network-security)
13. [Azure Private Link availability](https://learn.microsoft.com/azure/private-link/availability)
14. [Add and modify OpenTelemetry (Python log attributes)](https://learn.microsoft.com/azure/azure-monitor/app/opentelemetry-add-modify#modify-telemetry)
15. [Logging HOWTO: logging variable data](https://docs.python.org/3/howto/logging.html#logging-variable-data)
16. [AppTraces table reference](https://learn.microsoft.com/azure/azure-monitor/reference/tables/apptraces)
17. [KQL parse operator](https://learn.microsoft.com/kusto/query/parse-operator)
18. [Resource Graph Python quickstart](https://learn.microsoft.com/azure/governance/resource-graph/first-query-python)
19. [Resource Graph permissions](https://learn.microsoft.com/azure/governance/resource-graph/overview#permissions-in-azure-resource-graph)