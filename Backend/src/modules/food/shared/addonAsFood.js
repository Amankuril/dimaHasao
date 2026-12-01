import mongoose from 'mongoose';
import { FoodAddon } from '../restaurant/models/foodAddon.model.js';

/*
 * The cart shows a restaurant's approved add-ons (sides, drinks) with an "Add"
 * button, but the cart and order pricing only knew FoodItem: the add-on's id
 * was "Item not found" and nothing went into the cart. Here an add-on is
 * presented in the shape those paths read from a FoodItem, so it can be
 * carted, priced and ordered like a plain dish (no variants, no pricing rule).
 *
 * Sellable = it has a published (admin-approved) version, is not deleted and
 * the restaurant has it switched on.
 */
export const ADDON_CATEGORY_NAME = 'Add-ons';

const toFoodShape = (addon) => {
    const pub = addon.published;
    return {
        _id: addon._id,
        restaurantId: addon.restaurantId,
        name: pub.name,
        description: pub.description || '',
        price: Number(pub.price) || 0,
        otherPrice: 0,
        priceOnOtherPlatforms: 0,
        image: pub.image || (Array.isArray(pub.images) ? pub.images[0] : '') || '',
        images: Array.isArray(pub.images) ? pub.images : [],
        foodType: 'Veg',
        isAvailable: addon.isAvailable !== false,
        approvalStatus: 'approved',
        variants: [],
        categoryId: null,
        categoryName: ADDON_CATEGORY_NAME,
        isAddon: true,
    };
};

/** FoodItem-shaped docs for the ids that are sellable add-ons. */
export async function loadAddonsAsFoodDocs(ids = []) {
    const oids = [...new Set(ids.map(String))]
        .filter((id) => mongoose.Types.ObjectId.isValid(id))
        .map((id) => new mongoose.Types.ObjectId(id));
    if (!oids.length) return [];
    const addons = await FoodAddon.find({
        _id: { $in: oids },
        isDeleted: { $ne: true },
        published: { $ne: null },
    }).lean();
    return addons.filter((a) => a.published?.name).map(toFoodShape);
}
