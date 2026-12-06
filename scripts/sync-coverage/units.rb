# frozen_string_literal: true

# Names the method each mutant in evilution's JSON report sits in, as
# `unit`, so the coverage report can credit point 4 per method rather than
# per file (doc/sync/test-framework.md). Code outside a method belongs to
# its class or module. Run from backend/, where mutant paths are relative:
#
#   ruby ../scripts/sync-coverage/units.rb ../tmp/sync-coverage/evilution.json
require "json"
require "prism"

class Units
  Span = Data.define(:name, :first, :last)

  def initialize(path)
    @spans = collect(Prism.parse_file(path).value, [], false)
  end

  def at(line)
    containing = @spans.select { |span| span.first <= line && line <= span.last }
    innermost = containing.min_by { |span| span.last - span.first }
    if innermost
      innermost.name
    else
      "(top level)"
    end
  end

  private

  def collect(node, namespace, singleton)
    case node
    when Prism::ModuleNode, Prism::ClassNode
      inner = namespace + [node.constant_path.slice]
      [span(node, inner.join("::"))] + children(node, inner, false)
    when Prism::SingletonClassNode
      children(node, namespace, true)
    when Prism::DefNode
      [span(node, "#{namespace.join('::')}#{separator(node, singleton)}#{node.name}")]
    else
      children(node, namespace, singleton)
    end
  end

  def children(node, namespace, singleton)
    node.compact_child_nodes.flat_map { |child| collect(child, namespace, singleton) }
  end

  def separator(node, singleton)
    if singleton || node.receiver
      "."
    else
      "#"
    end
  end

  def span(node, name)
    Span.new(name, node.location.start_line, node.location.end_line)
  end
end

report_path = ARGV.fetch(0)
report = JSON.parse(File.read(report_path))
units = Hash.new { |cache, file| cache[file] = Units.new(file) }
%w[killed timed_out survived uncovered].each do |status|
  Array(report[status]).each { |mutant| mutant["unit"] = units[mutant["file"]].at(mutant["line"]) }
end
File.write(report_path, JSON.pretty_generate(report))
