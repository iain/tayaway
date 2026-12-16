# frozen_string_literal: true

require "spec_helper"

RSpec.describe "[SYNC-G-1012] ApiCacheControl" do
  def headers_for(path, headers)
    inner = ->(_env) { [200, headers.dup, [""]] }
    _status, out, _body = ApiCacheControl.new(inner).call({ "PATH_INFO" => path })
    out
  end

  it "passes the answer itself through untouched" do
    inner = ->(_env) { [201, {}, ["created"]] }

    status, _headers, body = ApiCacheControl.new(inner).call({ "PATH_INFO" => "/api/events" })

    expect([status, body]).to eq([201, ["created"]])
  end

  it "keeps the stricter rule a route set" do
    headers = headers_for("/api/settlements/net-transfers/payment-details", { "cache-control" => "private, no-store" })

    expect(headers["cache-control"]).to eq("private, no-store")
  end

  it "leaves what is not the API to its own rules" do
    headers = headers_for("/index.html", {})

    expect(headers).not_to have_key("cache-control")
  end
end
