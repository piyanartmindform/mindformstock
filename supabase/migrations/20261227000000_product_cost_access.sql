-- MINDFORM Security hardening, step 1 of 2: admin-only functions for the product cost price.
-- Target: MINDFORM (bttgvxzbggexjazgyuhy) only. Forward-only. Apply only after owner approval.
--
-- Adds two functions and changes nothing else, so the app before this one keeps working. Step 2
-- (20261228000000_product_cost_lockdown) takes products_mf.cost_thb away from direct API access; apply it only when the
-- app that uses these functions is live.

begin;

-- By id only: the API cuts a result off at max_rows, so the caller asks in batches and checks that every id was answered.
create or replace function get_product_costs(p_ids uuid[]) returns table (product_id uuid, cost_thb numeric)
language plpgsql stable security definer set search_path = public as $$
begin
  if not (mf_is_authorized() and is_admin_mf(auth.uid())) then
    raise exception 'ราคาต้นทุนดูได้เฉพาะผู้ดูแลระบบ (Admin)' using errcode = '42501';
  end if;
  return query select p.id, p.cost_thb from products_mf p where p.id = any (p_ids);
end $$;

-- Add (p_id null) or edit a product, cost price included, in one step. Same columns as the two product forms wrote before.
create or replace function save_product(p_id uuid, p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
  v_images text[] := array(select jsonb_array_elements_text(coalesce(p->'image_urls', '[]'::jsonb)));
begin
  if not (mf_is_authorized() and is_admin_mf(auth.uid())) then
    raise exception 'เพิ่มหรือแก้ไขสินค้าได้เฉพาะผู้ดูแลระบบ (Admin)' using errcode = '42501';
  end if;
  if not (p ? 'cost_thb') then -- never clear a cost because a caller forgot it
    raise exception 'ไม่มีข้อมูลราคาต้นทุน กรุณาโหลดหน้าใหม่' using errcode = 'P0001';
  end if;
  if p_id is null then
    insert into products_mf (category_id, name, model, brand, supplier, description, unit, min_stock_level, default_warranty_months, cost_thb, image_urls, current_stock, is_active)
    values ((p->>'category_id')::uuid, p->>'name', p->>'model', p->>'brand', p->>'supplier', p->>'description', p->>'unit', (p->>'min_stock_level')::int,
            (p->>'default_warranty_months')::int, (p->>'cost_thb')::numeric, v_images, 0, true)
    returning id into v_id;
  else
    update products_mf set category_id = (p->>'category_id')::uuid, name = p->>'name', model = p->>'model', brand = p->>'brand', supplier = p->>'supplier',
           description = p->>'description', unit = p->>'unit', min_stock_level = (p->>'min_stock_level')::int,
           default_warranty_months = (p->>'default_warranty_months')::int, cost_thb = (p->>'cost_thb')::numeric, image_urls = v_images, updated_at = now()
     where id = p_id
    returning id into v_id;
    if v_id is null then
      raise exception 'ไม่พบสินค้านี้' using errcode = 'P0001';
    end if;
  end if;
  return v_id;
end $$;

revoke all on function get_product_costs(uuid[]), save_product(uuid, jsonb) from public, anon;
grant execute on function get_product_costs(uuid[]), save_product(uuid, jsonb) to authenticated;

commit;
