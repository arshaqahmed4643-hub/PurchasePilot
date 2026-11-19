# PurchasePilot
## An AI-Powered Purchase and Protection Assistant
EGR 404 — Building Tools with Generative AI

## Team Members and Proposed Responsibilities
- Arshaq Ahmed: Receipt extraction, purchase database, and spending dashboard.
- Nate Masse: Return and warranty tracking, policy-document retrieval, and AI purchase assistant.
- Both members: Integration, testing, documentation, and final demonstration.

## Project Description
Purchase information is often scattered across receipts, order emails, warranty documents, and credit-card benefit guides. This makes it difficult to track spending, find purchase records, and understand available options when a product breaks or needs to be returned.

PurchasePilot will organize these records in a web application. Generative AI will extract purchase details from uploaded documents and answer questions using relevant purchase records and policy passages.

### Planned Core Features
- Upload receipt images, PDFs, and saved order confirmations.
- Extract merchant names, purchase dates, items, and prices into editable records.
- Display spending summaries by category.
- Track documented return deadlines and warranty expiration dates.
- Record refund status manually.
- Answer questions about purchases, warranties, and selected credit-card protections with references to uploaded documents.

For example, a user could upload a laptop receipt and relevant policies, then ask: "My laptop broke. What options might I have?" The assistant will explain potentially applicable protections and next steps, identifying missing information without guaranteeing coverage.

Ordinary application code will calculate spending totals and deadlines. AI processing results will be saved to reduce repeated API calls.

## Planned Resources
### Tools and Frameworks
- Python for application logic.
- Flask for the web application.
- SQLite for storing purchase records.
- OpenAI API for receipt extraction and document-grounded responses.
- API integration and prompt-design techniques practiced in class labs.

### Open-Source Repositories
- Flask: https://github.com/pallets/flask
- OpenAI Python SDK: https://github.com/openai/openai-python

### Data Sources
- At least 20 voluntarily provided, redacted receipts or order confirmations.
- A small collection of retailer return policies, manufacturer warranties, and credit-card benefit guides.
- Manually checked purchase details and policy answers for evaluation.

## Planned Deliverables
- A working web application prototype.
- A live demonstration covering receipt upload, purchase tracking, and policy questions.
- Source code in this repository.
- Setup instructions and user documentation.
- Evaluation results covering extraction accuracy, policy-answer correctness, citation accuracy, processing time, and API cost.

## Proposed Milestones
Milestones are relative to proposal approval and will be adjusted to the course schedule.

1. Week 1: Set up the database, interface, and test documents.
2. Week 2: Implement receipt extraction and the spending dashboard.
3. Week 3: Implement policy retrieval and return/warranty deadline tracking.
4. Week 4: Complete integration, evaluation, documentation, and demonstration preparation.

## Future Expansion
Potential extensions include automatic refund matching, small-business equipment and asset management, email synchronization, and integrations with banking or financial applications.

## Project Status
Proposal and planning stage. The features above describe the intended prototype and are not yet implemented.

## Current UI prototype (November 2026)

The [PurchasePilot app](purchasepilot-ui/README.md) supports manual purchase entry, receipt photo capture and upload, on-device text recognition, spending summaries, return deadlines, and warranty reminders. The implementation uses a JavaScript interface, Node.js, and local SQLite storage. See the app README for Windows desktop build and browser development instructions. The document-grounded purchase assistant remains planned work.
