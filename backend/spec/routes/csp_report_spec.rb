# frozen_string_literal: true

require "spec_helper"

RSpec.describe "CSP report endpoint" do
  let(:body) do
    {
      "csp-report" => {
        "document-uri" => "https://tayaway.nl/",
        "effective-directive" => "script-src",
        "blocked-uri" => "https://evil.example/x.js",
        "disposition" => "enforce"
      }
    }.to_json
  end

  # Browsers post violation reports with no session cookie, no CSRF header
  # and no X-Client-Version — the endpoint has to accept all three absences.
  it "accepts an unauthenticated, versionless report" do
    post "/api/csp-report", body, { "CONTENT_TYPE" => "application/csp-report", "HTTP_X_CLIENT_VERSION" => nil }

    expect(last_response.status).to eq(204)
    expect(last_response.body).to be_empty
    expect(DB[:csp_reports].first).to include(directive: "script-src", blocked_uri: "https://evil.example")
  end

  it "accepts a Reporting API batch" do
    batch = [{ "type" => "csp-violation",
               "body" => { "documentURL" => "https://tayaway.nl/", "effectiveDirective" => "img-src",
                           "blockedURL" => "https://cdn.example/a.png" } }].to_json

    post "/api/csp-report", batch, { "CONTENT_TYPE" => "application/reports+json" }

    expect(last_response.status).to eq(204)
    expect(DB[:csp_reports].first).to include(directive: "img-src")
  end

  # The Report-Only candidate policy posts here with ?d=report so its
  # violations don't read as "blocked in production today".
  it "labels reports from the Report-Only endpoint" do
    # No `disposition` in the payload — the case the query param exists for.
    silent = { "csp-report" => { "document-uri" => "https://tayaway.nl/",
                                 "effective-directive" => "style-src",
                                 "blocked-uri" => "inline" } }.to_json

    post "/api/csp-report?d=report", silent, { "CONTENT_TYPE" => "application/csp-report" }

    expect(last_response.status).to eq(204)
    expect(DB[:csp_reports].first[:disposition]).to eq("report")
  end

  it "rejects a malformed report" do
    post "/api/csp-report", "not json", { "CONTENT_TYPE" => "application/csp-report" }

    expect(last_response.status).to eq(400)
  end

  it "rejects a request without a body" do
    post "/api/csp-report", nil, { "CONTENT_TYPE" => "application/csp-report", "rack.input" => nil }

    expect(last_response.status).to eq(400)
  end

  # Falcon keeps the connection open until the body is read to the end or closed.
  it "closes a body that is too large without reading the rest" do
    input = StringIO.new("x" * 100_000)
    allow(input).to receive(:read).and_call_original

    post "/api/csp-report", nil, { "CONTENT_TYPE" => "application/csp-report", "rack.input" => input }

    expect(last_response.status).to eq(400)
    expect(input).to have_received(:read).once.with(CspReports::Record::MAX_BODY_BYTES + 1)
    expect(input).to be_closed
  end
end
