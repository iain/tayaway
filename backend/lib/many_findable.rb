# frozen_string_literal: true

# Mixin for synced models: loads many rows at once and names the model's
# table, for the change log (Sync::ChangeLog), which works across all types
# from ObjectRegistry. Include it inside `class << self`; the including
# class must define a private `dataset` method returning its row-proc'd
# dataset, as every synced model does.
module ManyFindable
  def find_many(ids)
    return [] if ids.empty?

    dataset.where(id: ids).all
  end

  def table_name
    dataset.first_source_table
  end
end
